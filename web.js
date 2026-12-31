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

	// 1. Сколько миллисекунд кадр занимает у процессора и у видеокарты: по этим числам игра сама снижает чёткость (tuner.gd).
	// Движок в браузере время видеокарты не меряет. Нет счётчика (Firefox) — urayMs остаётся 0, игра судит по частоте кадров.
	window.urayMs = 0
	window.urayCpu = 0
	window.urayGpu = ''
	let gl = null
	let ext = null
	let asked = null
	let turn = 0
	const take = HTMLCanvasElement.prototype.getContext
	HTMLCanvasElement.prototype.getContext = function (kind, how) {
		if (kind !== 'webgl2') return take.call(this, kind, how)
		const c = take.call(this, kind, { ...how, powerPreference: 'high-performance' }) // на ноутбуке с двумя видеокартами — мощная
		if (c && !gl && this.id === 'canvas') {
			gl = c
			// Движок каждый кадр спрашивает, включена ли обрезка, а браузер ради ответа останавливает процессор, пока видеокарта
			// не разберёт всю очередь. Помним ответ сами.
			let cut = false
			const on = c.enable.bind(c)
			const off = c.disable.bind(c)
			const get = c.getParameter.bind(c)
			c.enable = (k) => { if (k === 3089) cut = true; on(k) }
			c.disable = (k) => { if (k === 3089) cut = false; off(k) }
			c.getParameter = (k) => k === 3089 ? cut : get(k)
			// На вопрос «собрался ли шейдер» (35713) браузер отвечает, лишь дособрав его. Не спрашиваем: тогда обе половины
			// программы собираются одновременно, а ошибку, если она есть, покажет проверка всей программы.
			const ask = c.getShaderParameter.bind(c)
			c.getShaderParameter = (s, k) => k === 35713 ? true : ask(s, k)
			try {
				ext = c.getExtension('EXT_disjoint_timer_query_webgl2')
				const d = c.getExtension('WEBGL_debug_renderer_info')
				window.urayGpu = String(c.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : c.RENDERER))
				console.log('рисует: ' + window.urayGpu)
				if (/swiftshader|llvmpipe|software|basic render/i.test(window.urayGpu)) slow()
			} catch (e) { console.warn(e) }
		}
		return c
	}
	const clockIn = () => {
		if (!ext || gl.isContextLost()) return null
		if (asked) {
			if (gl.getQueryParameter(asked, gl.QUERY_RESULT_AVAILABLE)) {
				if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) window.urayMs = gl.getQueryParameter(asked, gl.QUERY_RESULT) / 1e6
				gl.deleteQuery(asked)
				asked = null
			}
			return null
		}
		if (++turn % 6) return null
		const q = gl.createQuery()
		gl.beginQuery(ext.TIME_ELAPSED_EXT, q)
		return q
	}
	const clockOut = (q) => {
		if (!q) return
		gl.endQuery(ext.TIME_ELAPSED_EXT)
		asked = q
	}
	const slow = () => {
		const b = document.createElement('div')
		b.id = 'uray-slow'
		b.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);max-width:620px;padding:12px 44px 12px 16px;background:#1b1f24ee;color:#fff;font:15px/1.4 sans-serif;border-radius:10px;z-index:9'
		b.textContent = 'Браузер рисует без видеокарты, поэтому игра будет сильно тормозить. Откройте настройки браузера → «Система», включите аппаратное ускорение и перезапустите браузер.'
		const x = document.createElement('button')
		x.textContent = '✕'
		x.style.cssText = 'position:absolute;right:8px;top:8px;border:0;background:none;color:#fff;font-size:18px;cursor:pointer'
		x.onclick = () => b.remove()
		b.append(x)
		document.body.append(b)
	}

	// 2. Скрытая вкладка: браузер перестаёт рисовать кадры, и у хозяина игры город бы замер вместе с гостями.
	// Пока вкладка скрыта, кадры идут от таймера.
	try {
		const real = window.requestAnimationFrame.bind(window)
		const wait = new Map()
		let last = 0
		const run = (id) => {
			const f = wait.get(id)
			if (f) {
				wait.delete(id)
				const t = performance.now()
				const q = clockIn()
				f(t)
				clockOut(q)
				window.urayCpu += (performance.now() - t - window.urayCpu) * 0.1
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

	// 3. Файл с городом лежит сжатым и по частям (parts.json); второй раз он берётся из памяти браузера.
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
