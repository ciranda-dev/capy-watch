const b4a = require('b4a')
const { URLSession, URLRequest } = require('bare-foundation')
const Watch = require('..')
const { serve } = require('./rpc')

const [storage, relay, blindPeers = '', keep] = Bare.argv

// bare-kit aborts the app on an uncaught error: said to the app instead
Bare.on('uncaughtException', (err) => report(err))
Bare.on('unhandledRejection', (err) => report(err))

// never index.js's storage/store: a store in the App Group gets a suspended watch killed
if (!keep) throw new Error('The worklet has no folder out of the App Group for its store')

const rpc = serve(
  Bare.IPC,
  () => new Watch(storage, { relay, fetch, blindPeers: keysOf(blindPeers), keep }),
  { push }
)

function report(err) {
  Bare.IPC.write(
    JSON.stringify({ event: 'error', data: { message: String(err?.message || err) } }) + '\n'
  )
}

Bare.on('teardown', () => rpc.close())

function keysOf(list) {
  return list.split(',').filter((key) => key.length > 0)
}

// The gateway that runs a relay also takes the push registrations of its rooms
async function push(relay, token, topics) {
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
