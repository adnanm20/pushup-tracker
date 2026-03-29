const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const bcrypt = require('bcryptjs');
const { body, validationResult } = require('express-validator');
const path = require('path');
const fs = require('fs');
const db = require('./db/database');

const app = express();
const PORT = process.env.PORT || 3000;

// Session store dir
const dataDir = process.env.DB_PATH || path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  store: new SQLiteStore({ db: 'sessions.db', dir: dataDir }),
  secret: process.env.SESSION_SECRET || 'pushup-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 60 * 60 * 1000 }
}));

// Template helper
function render(res, page, data = {}) {
  const template = fs.readFileSync(path.join(__dirname, 'views', page + '.html'), 'utf8');
  let html = template;
  for (const [key, val] of Object.entries(data)) {
    html = html.replaceAll(`{{${key}}}`, val ?? '');
  }
  res.send(html);
}

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.redirect('/login');
  next();
}

// ─── AUTH ROUTES ─────────────────────────────────────────────────────────────

app.get('/', (req, res) => {
  if (req.session.userId) return res.redirect('/dashboard');
  res.redirect('/login');
});

app.get('/login', (req, res) => {
  if (req.session.userId) return res.redirect('/dashboard');
  render(res, 'login', { error: '' });
});

app.post('/login',
  body('username').trim().notEmpty(),
  body('password').notEmpty(),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return render(res, 'login', { error: 'Please fill in all fields.' });

    const { username, password } = req.body;
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user || !bcrypt.compareSync(password, user.password)) {
      return render(res, 'login', { error: 'Invalid username or password.' });
    }
    req.session.userId = user.id;
    req.session.username = user.username;
    res.redirect('/dashboard');
  }
);

app.get('/register', (req, res) => {
  if (req.session.userId) return res.redirect('/dashboard');
  render(res, 'register', { error: '' });
});

app.post('/register',
  body('username').trim().isLength({ min: 2, max: 20 }).matches(/^[a-zA-Z0-9_]+$/),
  body('password').isLength({ min: 4 }),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return render(res, 'register', { error: 'Username must be 2-20 alphanumeric chars. Password min 4 chars.' });
    }
    const { username, password } = req.body;
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) return render(res, 'register', { error: 'Username already taken.' });

    const hash = bcrypt.hashSync(password, 10);
    db.prepare('INSERT INTO users (username, password) VALUES (?, ?)').run(username, hash);
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    req.session.userId = user.id;
    req.session.username = user.username;
    res.redirect('/dashboard');
  }
);

app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// ─── DASHBOARD ────────────────────────────────────────────────────────────────

app.get('/dashboard', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);

  // Today's total
  const todayTotal = db.prepare(`
    SELECT COALESCE(SUM(count), 0) as total FROM pushup_logs
    WHERE user_id = ? AND date(logged_at) = date('now')
  `).get(req.session.userId).total;

  // All-time total
  const allTimeTotal = db.prepare(`
    SELECT COALESCE(SUM(count), 0) as total FROM pushup_logs WHERE user_id = ?
  `).get(req.session.userId).total;

  // Last 14 days for chart
  const dailyData = db.prepare(`
    SELECT date(logged_at) as day, SUM(count) as total
    FROM pushup_logs WHERE user_id = ?
    GROUP BY day ORDER BY day DESC LIMIT 14
  `).all(req.session.userId).reverse();

  // Leaderboard (today)
  const leaderboard = db.prepare(`
    SELECT u.username,
      COALESCE(SUM(CASE WHEN date(p.logged_at) = date('now') THEN p.count ELSE 0 END), 0) as today,
      COALESCE(SUM(p.count), 0) as all_time,
      u.daily_goal
    FROM users u
    LEFT JOIN pushup_logs p ON p.user_id = u.id
    GROUP BY u.id ORDER BY today DESC
  `).all();

  // Recent logs for current user
  const recentLogs = db.prepare(`
    SELECT count, note, logged_at FROM pushup_logs
    WHERE user_id = ? ORDER BY logged_at DESC LIMIT 10
  `).all(req.session.userId);

  const goalPct = Math.min(100, Math.round((todayTotal / user.daily_goal) * 100));

  render(res, 'dashboard', {
    username: user.username,
    daily_goal: user.daily_goal,
    today_total: todayTotal,
    all_time_total: allTimeTotal,
    goal_pct: goalPct,
    daily_data: JSON.stringify(dailyData),
    leaderboard: JSON.stringify(leaderboard),
    recent_logs: JSON.stringify(recentLogs),
    goal_met: todayTotal >= user.daily_goal ? '1' : '0'
  });
});

// ─── PUSHUP LOGGING ───────────────────────────────────────────────────────────

app.post('/log',
  requireAuth,
  body('count').isInt({ min: 1, max: 10000 }),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid count.' });

    const { count, note } = req.body;
		const loggedAt = req.body.logged_at
			? new Date(req.body.logged_at).toISOString().replace('T', ' ').slice(0, 19)
			: null;

		if (loggedAt) {
			db.prepare('INSERT INTO pushup_logs (user_id, count, note, logged_at) VALUES (?, ?, ?, ?)').run(
				req.session.userId, parseInt(count), note || null, loggedAt
			);
		} else {
			db.prepare('INSERT INTO pushup_logs (user_id, count, note) VALUES (?, ?, ?)').run(
				req.session.userId, parseInt(count), note || null
			);
		}
    res.json({ success: true });
  }
);

app.post('/goal',
  requireAuth,
  body('daily_goal').isInt({ min: 1, max: 100000 }),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid goal.' });

    db.prepare('UPDATE users SET daily_goal = ? WHERE id = ?').run(
      parseInt(req.body.daily_goal), req.session.userId
    );
    res.json({ success: true });
  }
);

// ─── API ──────────────────────────────────────────────────────────────────────

app.get('/api/stats', requireAuth, (req, res) => {
  const todayTotal = db.prepare(`
    SELECT COALESCE(SUM(count), 0) as total FROM pushup_logs
    WHERE user_id = ? AND date(logged_at) = date('now')
  `).get(req.session.userId).total;

  const user = db.prepare('SELECT daily_goal FROM users WHERE id = ?').get(req.session.userId);
  res.json({ today: todayTotal, goal: user.daily_goal });
});

// ─── MANAGE LOGS ──────────────────────────────────────────────────────────────

app.get('/logs', requireAuth, (req, res) => {
  const logs = db.prepare(`
    SELECT id, count, note, logged_at FROM pushup_logs
    WHERE user_id = ? ORDER BY logged_at DESC
  `).all(req.session.userId);

  const user = db.prepare('SELECT username FROM users WHERE id = ?').get(req.session.userId);

  render(res, 'logs', {
    username: user.username,
    logs: JSON.stringify(logs)
  });
});

app.delete('/log/:id', requireAuth, (req, res) => {
  const log = db.prepare('SELECT user_id FROM pushup_logs WHERE id = ?').get(req.params.id);
  if (!log || log.user_id !== req.session.userId) return res.status(403).json({ error: 'Forbidden' });
  db.prepare('DELETE FROM pushup_logs WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.patch('/log/:id', requireAuth,
  body('count').isInt({ min: 1, max: 10000 }),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid count.' });

    const log = db.prepare('SELECT user_id FROM pushup_logs WHERE id = ?').get(req.params.id);
    if (!log || log.user_id !== req.session.userId) return res.status(403).json({ error: 'Forbidden' });

		const loggedAt = req.body.logged_at
			? new Date(req.body.logged_at).toISOString().replace('T', ' ').slice(0, 19)
			: null;

		if (loggedAt) {
			db.prepare('UPDATE pushup_logs SET count = ?, note = ?, logged_at = ? WHERE id = ?').run(
				parseInt(req.body.count), req.body.note || null, loggedAt, req.params.id
			);
		} else {
			db.prepare('UPDATE pushup_logs SET count = ?, note = ? WHERE id = ?').run(
				parseInt(req.body.count), req.body.note || null, req.params.id
			);
		}
    res.json({ success: true });
  }
);

// ─── ADMIN ────────────────────────────────────────────────────────────────────

function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) return res.redirect('/admin/login');
  next();
}

app.get('/admin/login', (req, res) => {
  if (req.session.isAdmin) return res.redirect('/admin');
  render(res, 'admin-login', { error_block: '' });
});

app.post('/admin/login', (req, res) => {
  const { username, password } = req.body;
  if (
    username === process.env.ADMIN_USER &&
    password === process.env.ADMIN_PASS
  ) {
    req.session.isAdmin = true;
    return res.redirect('/admin');
  }
  render(res, 'admin-login', { error_block: '<p class="error-msg">Invalid admin credentials.</p>' });
});

app.post('/admin/logout', (req, res) => {
  req.session.isAdmin = false;
  res.redirect('/admin/login');
});

app.get('/admin', requireAdmin, (req, res) => {
  const users = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.daily_goal,
      u.created_at,
      COUNT(p.id) as log_count,
      COALESCE(SUM(p.count), 0) as total_pushups,
      COALESCE(SUM(CASE WHEN date(p.logged_at) = date('now') THEN p.count ELSE 0 END), 0) as today_pushups
    FROM users u
    LEFT JOIN pushup_logs p ON p.user_id = u.id
    GROUP BY u.id
    ORDER BY u.created_at DESC
  `).all();

  render(res, 'admin', { users: JSON.stringify(users) });
});

app.delete('/admin/user/:id', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id);
  db.prepare('DELETE FROM pushup_logs WHERE user_id = ?').run(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ success: true });
});

app.patch('/admin/user/:id/password', requireAdmin,
  body('password').isLength({ min: 4 }),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Password must be at least 4 characters.' });
    const hash = bcrypt.hashSync(req.body.password, 10);
    db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, parseInt(req.params.id));
    res.json({ success: true });
  }
);

app.patch('/admin/user/:id/username', requireAdmin,
  body('username').trim().isLength({ min: 2, max: 20 }).matches(/^[a-zA-Z0-9_]+$/),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid username.' });
    const existing = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(req.body.username, parseInt(req.params.id));
    if (existing) return res.status(400).json({ error: 'Username already taken.' });
    db.prepare('UPDATE users SET username = ? WHERE id = ?').run(req.body.username, parseInt(req.params.id));
    res.json({ success: true });
  }
);

app.post('/admin/user', requireAdmin,
  body('username').trim().isLength({ min: 2, max: 20 }).matches(/^[a-zA-Z0-9_]+$/),
  body('password').isLength({ min: 4 }),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid username or password too short.' });
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(req.body.username);
    if (existing) return res.status(400).json({ error: 'Username already taken.' });
    const hash = bcrypt.hashSync(req.body.password, 10);
    db.prepare('INSERT INTO users (username, password) VALUES (?, ?)').run(req.body.username, hash);
    res.json({ success: true });
  }
);

app.listen(PORT, () => {
  console.log(`🏋️  Pushup Tracker running on port ${PORT}`);
});
