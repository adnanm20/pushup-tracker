# 💪 PushUp Tracker

A self-hosted pushup tracking app with leaderboards, graphs, and daily goals.

## Features

- **Account system** — register/login, sessions persisted across restarts
- **One-tap logging** — quick buttons for +1, +5, +10, +20, +50, +100 or any custom amount
- **Daily goal** — set and track a personal daily target with a progress bar
- **Leaderboard** — see all users' today count and all-time totals
- **Charts** — 14-day bar chart for yourself, grouped bar chart for leaderboard
- **Recent activity** — see your last 10 logged sets

## Quick Start (Docker)

```bash
# 1. Clone / copy the project
git clone <your-repo>
cd pushup-tracker

# 2. Edit docker-compose.yml — change SESSION_SECRET!

# 3. Build and run
docker compose up -d

# App will be available on port 3000
```

## Reverse Proxy (Nginx example)

```nginx
server {
    listen 80;
    server_name pushups.yourdomain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

For SSL, use Certbot: `certbot --nginx -d pushups.yourdomain.com`

## Reverse Proxy (Caddy example)

```caddy
pushups.yourdomain.com {
    reverse_proxy localhost:3000
}
```

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `DB_PATH` | `./data` | Directory for SQLite database files |
| `SESSION_SECRET` | `pushup-secret-change-me` | **Change this in production!** |

## Running Without Docker

```bash
npm install
node server.js
```

## Data

All data is stored in SQLite (`/data/pushups.db` in Docker, `./data/pushups.db` locally).
The Docker volume `pushup-data` persists data across container restarts.
