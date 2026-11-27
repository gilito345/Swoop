import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import type { ClientEvents, ServerEvents } from '../shared/protocol.js';
import { RoomManager, type RoomManagerOptions } from './rooms.js';
import { createStore, type RoomStore } from './store.js';
import { isRoomCode } from './security.js';

export interface StartOptions extends RoomManagerOptions {
  port?: number;
  store?: RoomStore;
  staticDir?: string | null;
}

export async function startServer(opts: StartOptions = {}) {
  const store = opts.store ?? createStore();
  await store.init();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    // Redirect to HTTPS in production when behind a proxy that terminates TLS.
    if (process.env.FORCE_HTTPS === '1' && req.headers['x-forwarded-proto'] === 'http') {
      return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
    }
    next();
  });

  const server = http.createServer(app);
  const corsOrigin = process.env.CORS_ORIGIN?.split(',').map((s) => s.trim());
  const io = new Server<ClientEvents, ServerEvents>(server, {
    cors: corsOrigin ? { origin: corsOrigin } : undefined,
    pingInterval: 10000,
    pingTimeout: 20000,
    maxHttpBufferSize: 16_000,
    connectionStateRecovery: { maxDisconnectionDuration: 0 }
  });
  const rooms = new RoomManager(io, store, opts);
  await rooms.restore();
  io.on('connection', (socket) => rooms.attach(socket));

  app.get('/api/health', (_req, res) => res.json({ ok: true, rooms: rooms.rooms.size }));
  app.get('/api/rooms/:code', (req, res) => {
    const code = req.params.code.toUpperCase();
    const room = isRoomCode(code) ? rooms.rooms.get(code) : undefined;
    if (!room) return res.status(404).json({ exists: false });
    res.json({ exists: true, phase: room.phase, open: room.phase === 'lobby' && room.seats.some((s) => s.kind !== 'human') });
  });

  const here = path.dirname(fileURLToPath(import.meta.url));
  const staticDir = opts.staticDir === undefined ? path.resolve(here, '../../client') : opts.staticDir;
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api|socket\.io).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  const sweeper = setInterval(() => rooms.sweep(), 60_000);
  const port = opts.port ?? Number(process.env.PORT ?? 3000);
  await new Promise<void>((resolve) => server.listen(port, resolve));
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  async function close() {
    clearInterval(sweeper);
    for (const code of [...rooms.rooms.keys()]) {
      for (const t of (rooms as unknown as { timers: Map<string, NodeJS.Timeout[]> }).timers.get(code) ?? []) clearTimeout(t);
    }
    io.close();
    await new Promise<void>((r) => server.close(() => r()));
    await store.close();
  }
  return { app, io, server, rooms, port: actualPort, close };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  startServer().then(({ port }) => console.log(`Swoop server listening on http://localhost:${port}`));
}
