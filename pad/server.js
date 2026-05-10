import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import express from 'express';
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.static(join(__dirname, 'dist')));

const DATA_FILE = join(__dirname, 'pad-data.json');
let cells = {};
try { cells = JSON.parse(readFileSync(DATA_FILE, 'utf8')); } catch {}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { writeFileSync(DATA_FILE, JSON.stringify(cells)); } catch {}
  }, 1000);
}

function setCell(row, col, char) {
  if (char === ' ') {
    if (cells[row]) {
      delete cells[row][col];
      if (Object.keys(cells[row]).length === 0) delete cells[row];
    }
  } else {
    if (!cells[row]) cells[row] = {};
    cells[row][col] = char;
  }
}

function allCells() {
  const out = [];
  for (const row of Object.keys(cells))
    for (const col of Object.keys(cells[row]))
      out.push([+row, +col, cells[row][col]]);
  return out;
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'init', cells: allCells() }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      if (msg.type === 'cell') {
        const { row, col, char } = msg;
        setCell(row, col, char);
        scheduleSave();
        wss.clients.forEach((client) => {
          if (client !== ws && client.readyState === WebSocket.OPEN)
            client.send(JSON.stringify({ type: 'cell', row, col, char }));
        });
      }
    } catch {}
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`Pad server → http://localhost:${PORT}`));
