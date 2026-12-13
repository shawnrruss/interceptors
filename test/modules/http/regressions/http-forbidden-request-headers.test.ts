// @vitest-environment happy-dom
/**
 * @see https://github.com/mswjs/msw/issues/2815
 */
import http from 'node:http'
import { BatchInterceptor } from '@mswjs/interceptors'
import { ClientRequestInterceptor } from '@mswjs/interceptors/ClientRequest'
import { FetchInterceptor } from '@mswjs/interceptors/fetch'
import { XMLHttpRequestInterceptor } from '@mswjs/interceptors/XMLHttpRequest'
import { toWebResponse } from '#/test/helpers'
import { waitForXMLHttpRequest } from '#/test/setup/helpers-neutral'
import { getTestServer } from '#/test/setup/vitest'

const server = getTestServer()
const interceptor = new BatchInterceptor({
  name: 'forbidden-request-headers',
  interceptors: [
    new ClientRequestInterceptor(),
    new FetchInterceptor(),
    new XMLHttpRequestInterceptor(),
  ],
})

beforeAll(() => {
  interceptor.apply()
})

afterEach(() => {
  interceptor.removeAllListeners()
  document.cookie = 'session=; max-age=0'
})

afterAll(() => {
  interceptor.dispose()
})

it('preserves Cookie and Content-Length on intercepted fetch requests and clones', async () => {
  let getRequest: Request | undefined
  let postHeaders: Headers | undefined
  let postClonedHeaders: Headers | undefined

  interceptor.on('request', ({ request, controller }) => {
    if (request.method === 'GET') {
      getRequest = request
    } else {
      postHeaders = request.headers
      postClonedHeaders = request.clone().headers
    }
    controller.respondWith(new Response('ok'))
  })

  document.cookie = 'session=abc'
  await fetch('/resource')
  await fetch('http://localhost/resource', { method: 'POST', body: 'a=1&b=2' })

  expect(getRequest).toBeInstanceOf(Request)
  expect(getRequest?.headers.get('cookie')).toBe('session=abc')
  expect(getRequest?.clone().headers.get('cookie')).toBe('session=abc')
  expect(getRequest?.clone().clone().headers.get('cookie')).toBe('session=abc')
  expect(postHeaders?.get('content-length')).toBe('7')
  expect(postHeaders?.get('host')).toBe('localhost')
  expect(postClonedHeaders?.get('content-length')).toBe('7')
})

it('preserves header edits and deletions across clones', async () => {
  let receivedRequest: Request | undefined

  interceptor.on('request', ({ request, controller }) => {
    receivedRequest = request
    controller.respondWith(new Response('ok'))
  })

  document.cookie = 'session=abc'
  await fetch('/resource')

  receivedRequest!.headers.delete('accept')
  const firstClone = receivedRequest!.clone()
  expect(firstClone.headers.has('accept')).toBe(false)
  expect(firstClone.headers.get('cookie')).toBe('session=abc')

  receivedRequest!.headers.delete('cookie')
  receivedRequest!.headers.set('x-custom', 'updated')
  const secondClone = receivedRequest!.clone()
  expect(secondClone.headers.get('cookie')).toBeNull()
  expect(secondClone.headers.get('x-custom')).toBe('updated')
  expect(secondClone.clone().headers.get('x-custom')).toBe('updated')
})

it('preserves forbidden headers on intercepted ClientRequest and XMLHttpRequest', async () => {
  let clientHeaders: Headers | undefined
  let xhrCookie: string | null | undefined

  interceptor.on('request', ({ request, controller }) => {
    if (request.method === 'POST') {
      clientHeaders = request.headers
    } else {
      xhrCookie = request.headers.get('cookie')
    }
    controller.respondWith(new Response('ok'))
  })

  const req = http.request('http://localhost/resource', {
    method: 'POST',
    headers: {
      Cookie: 'session=xyz',
      Origin: 'https://example.com',
      Referer: 'https://example.com/page',
      'Sec-Fetch-Site': 'same-origin',
      'Proxy-Authorization': 'Basic abc',
      'Content-Length': '5',
    },
  })
  req.end('hello')
  await toWebResponse(req)

  expect(clientHeaders?.get('cookie')).toBe('session=xyz')
  expect(clientHeaders?.get('origin')).toBe('https://example.com')
  expect(clientHeaders?.get('referer')).toBe('https://example.com/page')
  expect(clientHeaders?.get('sec-fetch-site')).toBe('same-origin')
  expect(clientHeaders?.get('proxy-authorization')).toBe('Basic abc')
  expect(clientHeaders?.get('content-length')).toBe('5')

  document.cookie = 'session=xhr-cookie'
  const xhr = new XMLHttpRequest()
  xhr.withCredentials = true
  xhr.open('GET', 'http://localhost/resource')
  xhr.send()
  await waitForXMLHttpRequest(xhr)

  expect(xhrCookie).toBe('session=xhr-cookie')
})

it('preserves forbidden headers on passthrough and reflects handler deletions', async () => {
  const untouched = http.get(server.http.url('/'), {
    headers: { Cookie: 'session=pass' },
  })
  const [untouchedRes] = await toWebResponse(untouched)
  expect(untouchedRes.headers.get('cookie')).toBe('session=pass')

  interceptor.once('request', ({ request }) => {
    expect(request.headers.get('cookie')).toBe('session=drop')
    request.headers.delete('cookie')
  })
  const deleted = http.get(server.http.url('/'), {
    headers: { Cookie: 'session=drop' },
  })
  const [deletedRes] = await toWebResponse(deleted)
  expect(deletedRes.headers.get('cookie')).toBeNull()
})
