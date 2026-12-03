import { defineConfig } from 'vite'
import { existsSync, readFileSync } from 'node:fs'

// The editor is served by the host under <app>/ui/ and calls ../api/. While working on the editor
// the page is at http://localhost:5174/ with hot reload, and /api goes to a host of your choice:
//   npm run dev          a host on this PC with fake parameters:  cargo run -p host -- --dev
//   npm run dev:camera   the app installed on the camera of ../camera.env (real parameters);
//                        only the editor is local, so no redeploy is needed for UI changes
export default defineConfig(({ mode }) => {
  let proxy = { target: 'http://127.0.0.1:2719', changeOrigin: true }
  let video = null // the camera's video socket, for the live view
  if (mode === 'camera') {
    if (!existsSync('../camera.env')) throw new Error('camera.env is missing (ip, username, password)')
    const env = {}
    for (const line of readFileSync('../camera.env', 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_]+)\s*[:=]\s*(.*)$/.exec(line)
      if (m) env[m[1].toLowerCase()] = m[2].trim()
    }
    const origin = 'https://' + env.ip
    proxy = {
      target: origin,
      changeOrigin: true,
      secure: false, // the camera's certificate is self-signed
      auth: env.username + ':' + env.password,
      // The app only accepts state-changing requests from a page of the camera itself.
      headers: { Origin: origin },
      rewrite: (path) => '/local/microservices' + path,
    }
    video = { target: origin, ws: true, changeOrigin: true, secure: false, auth: env.username + ':' + env.password, headers: { Origin: origin } }
  }
  return {
    base: './',
    build: { target: 'es2022', chunkSizeWarningLimit: 8000 },
    // The Inputs panel checks values with the rules of ../stdlib/inputs.js, the file the scripts use.
    server: { port: 5174, fs: { allow: ['..'] }, proxy: { '/api': proxy, ...(video ? { '/rtsp-over-websocket': video } : {}) } },
  }
})
