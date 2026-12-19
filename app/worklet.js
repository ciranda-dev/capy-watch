const b4a = require('b4a')
const { URLSession, URLRequest } = require('bare-foundation')
const Watch = require('..')
const { serve } = require('./rpc')

// The app's worklet: capy-watch in Bare (QuickJS-NG), served to Swift over Bare.IPC (rpc.js).
// Bare.argv: the folder it keeps its data in, the gateway's relay URL, the blind peers' keys
// (comma separated). A watch gives an app no sockets, so its only network is URLSession.
const [storage, relay, blindPeers = ''] = Bare.argv

const rpc = serve(
  Bare.IPC,
  () => new Watch(storage, { relay, fetch, blindPeers: keysOf(blindPeers) }),
  { push }
)

// bare-kit aborts the app on an uncaught error: said to the app instead
Bare.on('uncaughtException', (err) => report(err))
Bare.on('unhandledRejection', (err) => report(err))

function report(err) {
  Bare.IPC.write(
    JSON.stringify({ event: 'error', data: { message: String(err?.message || err) } }) + '\n'
  )
}

Bare.on('teardown', () => rpc.close())

function keysOf(list) {
  return list.split(',').filter((key) => key.length > 0)
}

// The gateway that runs the relay also takes the push registrations
async function push(token, topics) {
  const url = new URL('/v1/push/register', relay).href
  const body = b4a.from(JSON.stringify({ token, topics }))
  const headers = { 'content-type': 'application/json' }
  const res = await fetch(url, { method: 'POST', headers, body })
  if (res.status !== 200) throw new Error('The gateway took no push registration: ' + res.status)
}

function fetch(url, opts) {
  return new Promise((resolve, reject) => {
    const request = new URLRequest(url)
    request.httpMethod = opts.method
    for (const field in opts.headers) request.setValue(opts.headers[field], field)
    if (opts.body) request.httpBody = opts.body
    URLSession.shared
      .dataTask(request, (err, response, data) => {
        if (err) return reject(err)
        resolve({
          status: response.statusCode,
          arrayBuffer: () =>
            Promise.resolve(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
        })
      })
      .resume()
  })
}
