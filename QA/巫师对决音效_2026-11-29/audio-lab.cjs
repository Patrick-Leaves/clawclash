'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const page = fs.readFileSync(path.join(__dirname, 'audio-lab.html'));
const audio = fs.readFileSync(path.join(root, 'games/wizard/public/audio.js'));
function createAudioLabServer() {
  return http.createServer((request, response) => {
  if (request.method !== 'GET') {
    response.writeHead(405);
    response.end('Method Not Allowed');
    return;
  }
  if (request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(page);
    return;
  }
  if (request.url === '/audio.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(audio);
    return;
  }
  response.writeHead(404);
  response.end('Not Found');
  });
}

module.exports = { createAudioLabServer };

if (require.main === module) {
  const port = Number(process.env.WIZARD_AUDIO_LAB_PORT || 3010);
  const server = createAudioLabServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`巫师技能音效试听：http://127.0.0.1:${port}/`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}
