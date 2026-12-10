import { createApp } from './app.ts'
import { openDb } from './db.ts'

const port = Number(process.env.PORT ?? '3000')
const dbPath = process.env.DB_PATH ?? './data/padel.db'
const host = '0.0.0.0'
const app = createApp(openDb(dbPath))

const server = app.listen(port, host)
server.once('listening', () => {
  const address = server.address()
  const listeningPort = address && typeof address === 'object' ? address.port : port
  console.log(`Listening at http://${host}:${listeningPort}`)
})