// Урай — город: подключается к странице браузерной версии раньше движка
(() => {
	// 0. Игре нужны потоки, а браузер даёт их только странице с особыми заголовками. На itch.io их включает галочка
	// SharedArrayBuffer, на остальных сайтах заголовки добавляет sw.js; ему нужна одна перезагрузка страницы.
	if (!window.crossOriginIsolated) {
		const KEY = 'uray-reload'
		const n = +(sessionStorage.getItem(KEY) || 0)
		const sorry = () => {
			document.documentElement.style.visibility = ''
			const t = document.getElementById('status-notice')
			if (t) t.textContent = window.isSecureContext
				? 'Браузер не дал игре потоки. Откройте страницу в обычном (не приватном) окне Chrome, Edge или Firefox. Если игра на itch.io, в её настройках нужна галочка SharedArrayBuffer support.'
				: 'Игру нужно открывать с сайта по адресу https://, а не файлом с диска.'
		}
		if ('serviceWorker' in navigator && n < 3) {
			document.documentElement.style.visibility = 'hidden'
			sessionStorage.setItem(KEY, n + 1)
			const go = async () => {
				await navigator.serviceWorker.register('sw.js')
				await navigator.serviceWorker.ready
				if (!navigator.serviceWorker.controller) {
					await Promise.race([new Promise((d) => navigator.serviceWorker.addEventListener('controllerchange', d, { once: true })), new Promise((d) => setTimeout(d, 3000))])
				}
				location.reload()
			}
			go().catch((e) => { console.warn(e); sorry() })
		} else {
			window.addEventListener('load', () => setTimeout(sorry, 100))
		}
	} else {
		try { sessionStorage.removeItem('uray-reload') } catch (e) { /* ничего */ }
	}

	// 1. Скрытая вкладка: браузер перестаёт рисовать кадры, и у хозяина игры город бы замер вместе с гостями.
	// Пока вкладка скрыта, кадры идут от таймера.
	try {
		const real = window.requestAnimationFrame.bind(window)
		const wait = new Map()
		let last = 0
		const run = (id) => {
			const f = wait.get(id)
			if (f) {
				wait.delete(id)
				f(performance.now())
			}
		}
		const clock = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 33)'], { type: 'text/javascript' })))
		clock.onmessage = () => {
			if (document.hidden) {
				for (const id of [...wait.keys()]) run(id)
			}
		}
		window.requestAnimationFrame = (f) => {
			const id = ++last
			wait.set(id, f)
			real(() => run(id))
			return id
		}
		window.cancelAnimationFrame = (id) => wait.delete(id)
	} catch (e) {
		console.warn(e)
	}

	// 2. Файл с городом лежит сжатым и по частям (parts.json); второй раз он берётся из памяти браузера.
	const plain = window.fetch.bind(window)
	const piece = async (store, url) => {
		const old = store && await store.match(url)
		if (old) return old.arrayBuffer()
		for (let i = 0; ; i++) {
			try {
				const r = await plain(url)
				if (!r.ok) throw new Error(`${url}: ${r.status}`)
				const b = await r.arrayBuffer()
				if (store) await store.put(url, new Response(b.slice(0))).catch(() => {})
				return b
			} catch (e) {
				if (i === 3) throw e
				await new Promise((d) => setTimeout(d, 1000 * (i + 1)))
			}
		}
	}
	window.fetch = async (what, how) => {
		const name = String(what && what.url || what).split(/[?#]/)[0]
		if (!name.endsWith('index.pck') || !window.DecompressionStream) return plain(what, how)
		const head = await plain('parts.json', { cache: 'no-cache' })
		if (!head.ok) return plain(what, how)
		const { key, parts } = await head.json()
		let store = null
		try {
			for (const k of await caches.keys()) if (k.startsWith('uray-pack-') && k !== `uray-pack-${key}`) await caches.delete(k)
			store = await caches.open(`uray-pack-${key}`)
		} catch (e) { /* без хранилища просто скачаем */ }
		const got = []
		const ask = (i) => {
			if (i < parts.length && !got[i]) {
				got[i] = piece(store, `${parts[i]}?${key}`)
				got[i].catch(() => {})
			}
		}
		let i = 0
		const all = new ReadableStream({
			async pull(c) {
				if (i === parts.length) return c.close()
				for (let k = i; k < i + 4; k++) ask(k)
				c.enqueue(new Uint8Array(await got[i]))
				got[i++] = true
			},
		}, { highWaterMark: 1 })
		return new Response(all.pipeThrough(new DecompressionStream('gzip')), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
	}
})()
