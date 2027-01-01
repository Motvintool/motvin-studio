/**
 * The zoom and pan benchmark, like Figma's own scripted ones: makes a big test file in the browser's storage, opens it
 * signed in as a pretend user, zooms and pans with the wheel and prints frame times (median, 95th, worst) and the
 * painter's stats. Run with the dev server up:  npm run bench -- big 103   (a 103 MB file; "small 300" = 300 icons).
 * Add "shot" for pictures mid-zoom, "prof" for a CPU profile of a zoom. Numbers only mean something plugged in.
 */
const { chromium } = require('playwright');
const mix = 'small';
const [KIND, N] = [process.argv[2], +process.argv[3]];
const MB = N;
const MIX = {
  small: [[200, 8e3]],
  mixed: [
    [150, 8e3],
    [40, 3e5],
    [8, 2e6],
    [2, 18e6],
  ],
  many: [[1000, 8e3]],
}[mix];
(async () => {
  const b = await chromium.launch({
    channel: 'chromium',
    args: [
      '--enable-precise-memory-info',
      '--enable-gpu',
      '--use-angle=metal',
      '--ignore-gpu-blocklist',
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan,WebGPU',
    ],
  });
  const errors = [];
  const gpuNotes = [];
  const p = await (await b.newContext({ viewport: { width: 1720, height: 940 }, deviceScaleFactor: 2 })).newPage();
  p.on('pageerror', (e) => {
    const msg = (process.env.STACK ? e.stack || e.message : e.message).slice(0, 600);
    if (!errors.includes(msg)) errors.push(msg);
  });
  p.on('console', (m) => {
    if (m.text().includes('[motvin gpu]')) gpuNotes.push(m.text().slice(0, 300));
  });
  // GPU=webgl2 or GPU=webgpu picks the card's backend; SEED makes the same shapes each run (to compare pictures).
  if (process.env.GPU) await p.addInitScript((g) => localStorage.setItem('mvs-gpu', g), process.env.GPU);
  if (process.env.SEED)
    await p.addInitScript((seed) => {
      let x = seed >>> 0 || 1;
      Math.random = () => {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        return ((x >>> 0) % 1e9) / 1e9;
      };
    }, +process.env.SEED);
  let patched = 0;
  p.on('worker', (w) => {
    console.log('worker started', w.url().split('/').pop().slice(0, 40));
    w.on('close', () => console.log('worker closed'));
  });
  await p.route(process.env.AUTH_GLOB || '**/src/lib/firebase/auth.ts*', async (r) => {
    const res = await r.fetch();
    let t = await res.text();
    const n = t
      .replace(
        /function getAuthSnapshot\(\)\s*\{/g,
        (m) => (patched++, m + ' return window.__me ??= {uid:"bench",email:"b@example.test",displayName:"Bench",isAnonymous:false};'),
      )
      // (A token too, so the page's question to Motvin's server about Drive gets its stubbed answer at once; without
      // one the gate waits 4 s for an answer that never comes, which is no part of opening a file.)
      .replace(/function getIdToken\([^)]*\)\s*\{/g, (m) => m + ' return Promise.resolve("bench");');
    await r.fulfill({ response: res, body: n });
  });
  // Motvin's server, standing in: Drive isn't set up. (The page asks with a token, so the browser asks leave first —
  // the OPTIONS request — and that must be allowed too, or the page waits 4 s for an answer that never comes.)
  await p.route('**/api/studio/drive**', (r) =>
    r.fulfill({
      status: r.request().method() === 'OPTIONS' ? 204 : 200,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
      },
      body: r.request().method() === 'OPTIONS' ? '' : '{"success":true,"data":{"configured":false,"connected":false,"email":null,"connected_at":null}}',
    }),
  );
  await p.addInitScript(() => {
    window.__r = [];
    window.__long = [];
    window.__g = 0;
    const og = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (k) {
      if (this.name === 'files' && k[0] !== '~') window.__g++;
      return og.apply(this, arguments);
    };
    const g = IDBIndex.prototype.getAll;
    IDBIndex.prototype.getAll = function (...a) {
      const t = performance.now();
      const q = g.apply(this, a);
      if (this.objectStore.name === 'files')
        q.addEventListener('success', () => {
          const v = q.result;
          window.__r.push(Math.round(performance.now() - t));
        });
      return q;
    };
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ type: 'longtask', buffered: true });
    window.__loaf = [];
    new PerformanceObserver((l) =>
      l.getEntries().forEach((e) =>
        window.__loaf.push({
          d: Math.round(e.duration),
          render: Math.round(e.startTime + e.duration - e.renderStart),
          styleLayout: Math.round(e.startTime + e.duration - e.styleAndLayoutStart),
          scripts: e.scripts.map(
            (x) =>
              (x.invoker || x.sourceFunctionName || '?').slice(0, 70) +
              ':' +
              Math.round(x.duration) +
              (x.forcedStyleAndLayoutDuration ? '/forced' + Math.round(x.forcedStyleAndLayoutDuration) : ''),
          ),
        }),
      ),
    ).observe({ type: 'long-animation-frame', buffered: true });
  });
  await p.goto(`http://localhost:${process.env.PORT || 3002}/studio/login`, { waitUntil: 'load' });
  await p.waitForTimeout(3000);

  const made = await p.evaluate(
    async ([kind, N]) => {
      const db = await new Promise((r, j) => {
        const q = indexedDB.open('motvin-studio', 2);
        q.onupgradeneeded = () => {
          q.result.createObjectStore('pieces', { keyPath: 'id' }).createIndex('file', 'file');
          for (const s of ['files', 'projects'])
            if (!q.result.objectStoreNames.contains(s)) q.result.createObjectStore(s, { keyPath: 'id' }).createIndex('owner', 'owner');
        };
        q.onsuccess = () => r(q.result);
        q.onerror = () => j(q.error);
      });
      const now = Date.now(),
        R = (n) => Math.random() * n;
      let all;
      if (kind === 'big') {
        const PAGES = 10,
          BOARDS = 25,
          each = (N * 1e6) / PAGES / BOARDS;
        const board = (pg, i) => {
          let d = '';
          while (d.length < each)
            d += `<path d="M${R(500)} ${R(500)}C${R(500)} ${R(500)} ${R(500)} ${R(500)} ${R(500)} ${R(500)}Z" fill="hsl(${((pg * 36 + i * 5) % 360) + Math.floor(R(50))}, 70%, ${30 + Math.floor(R(45))}%)"/>\n`;
          return {
            id: `p${pg}b${i}`,
            name: `B${pg}-${i}`,
            x: (i % 5) * 600,
            y: Math.floor(i / 5) * 600,
            source: `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${d}</svg>`,
          };
        };
        all = [...Array(PAGES)].map((_, g) => [...Array(BOARDS)].map((_, i) => board(g, i)));
      } else if (kind === 'figma') {
        // One artboard as Figma exports it: a clipped group of N filled triangles (the "scattered" test file).
        let d = '';
        for (let i = 0; i < N; i++) {
          const [x, y] = [R(500), R(500)];
          d += `<path d="M${x} ${y}L${x + R(120) - 60} ${y + R(120) - 60}C${x + R(120) - 60} ${y + R(120) - 60} ${x + R(80) - 40} ${y + R(80) - 40} ${x + R(120) - 60} ${y + R(120) - 60}Z" fill="hsl(${20 + R(40)},${60 + R(30)}%,${45 + R(30)}%)"/>\n`;
        }
        const src = `<svg width="500" height="500" viewBox="0 0 500 500" fill="none" xmlns="http://www.w3.org/2000/svg">\n<g clip-path="url(#clip0_1_2)">\n${d}</g>\n<defs>\n<clipPath id="clip0_1_2">\n<rect width="500" height="500" fill="white"/>\n</clipPath>\n</defs>\n</svg>`;
        all = [[{ id: 'one', name: 'Untitled', x: 0, y: 0, source: src }]];
      } else if (kind === 'one') {
        // One artboard holding N stroked paths (a traced drawing), like a file that stuttered zooming at 700–2500%.
        let d = '';
        for (let i = 0; i < N; i++)
          d += `<path d="M${R(512)} ${R(512)}c${R(40) - 20} ${R(40) - 20} ${R(40) - 20} ${R(40) - 20} ${R(60) - 30} ${R(60) - 30}s${R(40) - 20} ${R(40) - 20} ${R(60) - 30} ${R(60) - 30}" fill="none" stroke="hsl(${(i * 7) % 360},60%,${40 + (i % 40)}%)" stroke-width="${1 + (i % 3)}" stroke-linecap="round"/>\n`;
        all = [
          [
            {
              id: 'one',
              name: 'Untitled',
              x: 0,
              y: 0,
              source: `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${d}</svg>`,
            },
          ],
        ];
      } else {
        const W = Math.ceil(Math.sqrt(N));
        const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${inner}</svg>`;
        const ln = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
        const png = (() => {
          const c = document.createElement('canvas');
          c.width = c.height = 64;
          const x = c.getContext('2d');
          for (let i = 0; i < 64; i++) {
            x.fillStyle = `hsl(${i * 6},80%,50%)`;
            x.fillRect((i % 8) * 8, (i >> 3) * 8, 8, 8);
          }
          return c.toDataURL();
        })();
        const kinds = [
          (i) => svg(`<circle cx="12" cy="12" r="${6 + (i % 4)}" ${ln}/><path d="M12 ${4 + (i % 3)}v8l4 2" ${ln}/>`),
          (i) => svg(`<path d="M4 12 C ${i % 9} 2 20 2 20 12 S 12 22 4 12Z" fill="hsl(${(i * 37) % 360},70%,50%)"/><path d="M8 12h8" ${ln}/>`),
          (i) =>
            svg(
              `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${(i * 53) % 360},80%,60%)"/><stop offset="1" stop-color="#223"/></linearGradient></defs><rect x="3" y="3" width="18" height="18" rx="5" fill="url(#g)"/>`,
            ),
          (i) => svg(`<rect x="3" y="5" width="18" height="14" rx="2" fill="#fff" stroke="#111" stroke-width="1.5" opacity="0.8"/><path d="M3 9h18" ${ln}/>`),
          ...(kind === 'mix'
            ? [
                (i) => svg(`<text x="2" y="16" font-family="Arial" font-size="10" fill="#c22">T${i}</text>`),
                () => svg(`<image x="3" y="3" width="18" height="18" href="${png}"/>`),
                () =>
                  svg(
                    `<defs><filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="2" stdDeviation="1.5" flood-color="#000" flood-opacity="0.4"/></filter></defs><rect x="5" y="5" width="13" height="13" rx="3" fill="#39f" filter="url(#s)"/>`,
                  ),
                () =>
                  svg(
                    `<defs><pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="2" height="2" fill="#e33"/></pattern></defs><rect x="3" y="3" width="18" height="18" fill="url(#p)"/>`,
                  ),
                () =>
                  svg(`<defs><mask id="m"><circle cx="12" cy="12" r="8" fill="#fff"/></mask></defs><rect width="24" height="24" fill="#2a6" mask="url(#m)"/>`),
                () =>
                  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" data-mvs-fill="#ffd400"><circle cx="12" cy="12" r="5" fill="#111"/></svg>`,
                () => svg(`<style>.a{fill:#a0f}</style><rect class="a" x="4" y="4" width="16" height="16"/>`),
              ]
            : []),
        ];
        const step = kind === 'mix' ? 19 : 40;
        all = [
          [...Array(N)].map((_, i) => ({
            id: 'a' + i,
            name: 'I' + i,
            x: (i % W) * step,
            y: Math.floor(i / W) * (kind === 'mix' ? 34 : 40),
            w: 24,
            h: 24,
            source: kinds[i % kinds.length](i),
          })),
        ];
      }
      let f = {
        id: 'bigbigbigbigbig1',
        owner: 'bench',
        tool: 'logo',
        name: 'Big',
        projectId: null,
        source: all[0][0].source,
        frames: all[0],
        pages: all.map((frames, g) => ({ id: 'g' + g, name: 'Page ' + (g + 1), frames: g ? frames : [] })),
        pageId: 'g0',
        createdAt: now,
        updatedAt: now,
        trashedAt: null,
      };
      // Kept as the app keeps a big file: each artboard's drawing as a piece of its own (see fileParts.ts), the
      // file itself holding only their names; so opening it reads the pieces, as a real 103 MB file does.
      const printOf = (text) => {
        let a = 0xdeadbeef,
          b = 0x41c6ce57,
          c = 0x2f8a6d13,
          d = 0x9b05688c;
        for (let i = 0; i < text.length; i++) {
          const x = text.charCodeAt(i);
          a = Math.imul(a ^ x, 2654435761);
          b = Math.imul(b ^ x, 1597334677);
          c = Math.imul(c ^ x, 3432918353) + 0x6d2b79f5;
          d = Math.imul(d ^ x, 461845907) + 0x3c6ef372;
        }
        const mix = (p, q) => {
          p = Math.imul(p ^ (p >>> 16), 2246822507) ^ Math.imul(q ^ (q >>> 13), 3266489909);
          q = Math.imul(q ^ (q >>> 16), 2246822507) ^ Math.imul(p ^ (p >>> 13), 3266489909);
          return (4294967296 * (2097151 & q) + (p >>> 0)).toString(36);
        };
        return `${text.length.toString(36)}.${mix(a, b)}.${mix(c, d)}`;
      };
      const pieces = [];
      const bare = (list) =>
        list.map((x) => {
          if (x.source.length < 1000) return x;
          const id = `${f.id}~${printOf(x.source)}`;
          pieces.push({ id, file: f.id, source: x.source });
          return { ...x, source: '', part: id, len: x.source.length };
        });
      const big = JSON.stringify(f).length > 1e6;
      if (big) {
        const same = [...(f.frames ?? []), ...(f.pages ?? []).flatMap((p) => p.frames)].find((x) => x.source === f.source);
        const srcId = `${f.id}~${printOf(f.source)}`;
        if (!same) pieces.push({ id: srcId, file: f.id, source: f.source });
        f = {
          ...f,
          source: '',
          frames: bare(f.frames),
          pages: f.pages.map((p) => (p.frames.length ? { ...p, frames: bare(p.frames) } : p)),
          split: { rev: 'bench', source: same ? `${f.id}~${printOf(same.source)}` : srcId, len: f.source.length },
        };
      }
      try {
        await new Promise((r, j) => {
          const t = db.transaction(['files', 'pieces'], 'readwrite');
          t.objectStore('files').put(f);
          for (const pc of pieces) t.objectStore('pieces').put(pc);
          t.oncomplete = r;
          t.onabort = t.onerror = () => j(t.error);
        });
      } catch (e) {
        return 'browser refused: ' + e.message;
      } finally {
        db.close();
      }
      return Math.round(JSON.stringify(f).length / 1e6) + ' MB';
    },
    [KIND, N],
  );
  const out = { MB, made };
  if (made.startsWith('browser')) {
    console.log(JSON.stringify(out));
    return b.close();
  }
  const mem = () =>
    p.evaluate(() => ({
      mb: Math.round(performance.memory.usedJSHeapSize / 1e6),
      limit: Math.round(performance.memory.jsHeapSizeLimit / 1e6),
      long: Math.max(0, ...__long.splice(0)),
    }));

  await p.addInitScript(() => {
    const o = WebGL2RenderingContext.prototype.texImage2D;
    window.__tex = [];
    WebGL2RenderingContext.prototype.texImage2D = function (...a) {
      const x = a[a.length - 1],
        t = performance.now();
      o.apply(this, a);
      const ms = performance.now() - t;
      if (ms > 20)
        window.__tex.push([
          Math.round(ms),
          x?.constructor?.name,
          x?.naturalWidth,
          x?.naturalHeight,
          x?.src?.length,
          decodeURIComponent(x?.src?.slice(0, 700) ?? '').slice(0, 420),
        ]);
    };
  });
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  // How long the file takes to open: the editor there, the first artboards on the card, every artboard on it.
  async function profiled(fn) {
    await cdp.send('Profiler.start');
    await fn();
    const { profile } = await cdp.send('Profiler.stop');
    const self = {},
      by = new Map(profile.nodes.map((n) => [n.id, n])),
      kids = new Map();
    for (const n of profile.nodes) for (const c of n.children ?? []) kids.set(c, n.id);
    const incl = {};
    profile.samples.forEach((id, i) => {
      const d = profile.timeDeltas[i] / 1000;
      const nm = (n) => n.callFrame.functionName + ' ' + n.callFrame.url.split('/').pop().slice(0, 24) + ':' + n.callFrame.lineNumber;
      const n = by.get(id);
      self[nm(n)] = (self[nm(n)] ?? 0) + d;
      const sn = new Set();
      for (let x = id; x; x = kids.get(x)) {
        const k = nm(by.get(x));
        if (!sn.has(k)) {
          sn.add(k);
          incl[k] = (incl[k] ?? 0) + d;
        }
      }
    });
    const top = (o, n) =>
      Object.entries(o)
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([k, v]) => Math.round(v) + ' ' + k);
    console.log(' self', top(self, 16).join(' | '));
    console.log(
      ' incl',
      top(incl, 70)
        .filter((x) => !/node_modules_next|\(root\)/.test(x))
        .join(' | '),
    );
  }
  const t0 = Date.now();
  // TRACE=1: what the page waits on while opening (requests over 300 ms, and when its parts appear).
  if (process.env.TRACE) {
    p.on('console', (m) => console.log(`  ${Date.now() - t0} ms: console.${m.type()} ${m.text().slice(0, 120)}`));
    p.on('requestfinished', async (r) => {
      const t = r.timing();
      const ms = Math.round(t.responseEnd - t.startTime);
      console.log(
        `  ${Date.now() - t0} ms: request ${ms} ms ${r
          .url()
          .replace(/^http:\/\/localhost:\d+/, '')
          .slice(0, 90)}`,
      );
    });
    p.on('requestfailed', (r) => console.log(`  request FAILED ${r.url().slice(0, 90)} ${r.failure()?.errorText}`));
    const seen = new Set();
    const poll = setInterval(() => {
      void p
        .evaluate(() =>
          [...document.querySelectorAll('body *')]
            .slice(0, 400)
            .map((e) => (e.className && typeof e.className === 'string' ? e.className.split(' ')[0] : ''))
            .filter(Boolean)
            .filter((c, i, a) => a.indexOf(c) === i)
            .slice(0, 12)
            .join(' '),
        )
        .then((have) => {
          for (const h of have.split(' ').filter(Boolean))
            if (!seen.has(h)) {
              seen.add(h);
              console.log(`  ${Date.now() - t0} ms: ${h}`);
            }
        })
        .catch(() => {});
    }, 50);
    setTimeout(() => clearInterval(poll), 20000);
  }
  const opening = async () => {
    await p.goto(`http://localhost:${process.env.PORT || 3002}/studio/icon/bigbigbigbigbig1`);
    await p.waitForSelector('.mvs-save', { timeout: 60000 });
  };
  if (process.env.PROF === 'open') await profiled(opening);
  else await opening();
  const tEditor = Date.now() - t0;
  await p.waitForFunction(() => +(document.querySelector('.mvs-gl-boards')?.dataset.boards ?? 0) > 0, null, { timeout: 60000 }).catch(() => {});
  const tFirst = Date.now() - t0;
  const nBoards = await p.evaluate(() => document.querySelectorAll('.mvs-frame-boxes > *').length);
  await p.waitForFunction((n) => +(document.querySelector('.mvs-gl-boards')?.dataset.boards ?? 0) >= n, nBoards, { timeout: 60000 }).catch(() => {});
  const tAll = Date.now() - t0;
  const asked = await p.evaluate(() => localStorage.getItem('mvs-drive-asked'));
  const backend = await p.evaluate(() => document.querySelector('.mvs-canvas')?.dataset.glBackend ?? document.querySelector('.mvs-gl-art')?.dataset.backend);
  console.log('open', JSON.stringify({ editor: tEditor, firstBoards: tFirst, allBoards: tAll, boards: nBoards, driveAsked: asked, backend }));
  // EDIT: into point editing on a shape (the handle layers draw), a picture; LOSE: the WebGPU device "lost", a picture
  // again once the canvases have started over on WebGL 2.
  if (process.env.EDIT) {
    const box = await p.evaluate(() => {
      const r = document.querySelector('.mvs-frame-boxes > *')?.getBoundingClientRect();
      return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await p.mouse.dblclick(box.x, box.y);
    await p.waitForTimeout(400);
    await p.mouse.dblclick(box.x, box.y);
    await p.waitForTimeout(800);
    const dots = await p.evaluate(() =>
      [...document.querySelectorAll('.mvs-gl-handles, .mvs-gl-lines')].map((c) => `${c.className}:${c.dataset.dots ?? c.dataset.lines}`),
    );
    console.log('edit', JSON.stringify({ dots, backend: await p.evaluate(() => document.querySelector('.mvs-canvas')?.dataset.glBackend) }));
    await p.screenshot({ path: __dirname + `/${KIND}-edit.png` });
  }
  // PICK: the open artboard picked (its name clicked), then a zoom in with a picture every few steps, mid-gesture.
  if (process.env.PICK) {
    const lbl = await p.evaluate(() => {
      const r = document.querySelector('.mvs-world > .mvs-frame-label')?.getBoundingClientRect();
      return r && { x: r.x + 10, y: r.y + r.height / 2 };
    });
    await p.mouse.click(lbl.x, lbl.y);
    await p.waitForTimeout(600);
    await p.screenshot({ path: __dirname + `/${KIND}-pick0.png` });
    const r = await p.evaluate(() => document.querySelector('.mvs-canvas').getBoundingClientRect().toJSON());
    await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await p.keyboard.down('Meta');
    for (let i = 1; i <= 60; i++) {
      await p.mouse.wheel(0, 14);
      await p.waitForTimeout(16);
    }
    await p.keyboard.up('Meta');
    await p.waitForTimeout(800);
    await p.screenshot({ path: __dirname + `/${KIND}-pick-out.png` });
    await p.keyboard.down('Meta');
    for (let i = 1; i <= 12; i++) {
      await p.mouse.wheel(0, -14);
      await p.waitForTimeout(16);
      if (i % 3 === 0) await p.screenshot({ path: __dirname + `/${KIND}-pick${i}.png` });
    }
    await p.keyboard.up('Meta');
    await p.waitForTimeout(800);
    await p.screenshot({ path: __dirname + `/${KIND}-pick-settled.png` });
  }
  // NEWBOARD=1: draw an empty artboard (tool F) on empty canvas, keep it picked, zoom in with Cmd+wheel; reports the
  // SVG's drawn width vs its live transform each step (the box seen far too big in a recording).
  if (process.env.NEWBOARD) {
    const vp = await p.evaluate(() => document.querySelector('.mvs-viewport, .mvs-stage').getBoundingClientRect().toJSON());
    await p.mouse.click(vp.x + vp.width * 0.5, vp.y + vp.height * 0.85);
    await p.waitForTimeout(200);
    await p.keyboard.press('f');
    await p.waitForTimeout(200);
    const [bx, by] = [vp.x + vp.width * 0.45, vp.y + vp.height * 0.75];
    await p.mouse.move(bx, by);
    await p.mouse.down();
    for (let i = 1; i <= 10; i++) {
      await p.mouse.move(bx + i * 6, by + i * 5);
      await p.waitForTimeout(16);
    }
    await p.mouse.up();
    await p.waitForTimeout(900);
    await p.screenshot({ path: __dirname + `/${KIND}-nb0.png` });
    const probe = () =>
      p.evaluate(() => {
        const svg = document.querySelector('svg.mvs-canvas');
        const pk = document.querySelector('.mvs-frame-pickbox, .mvs-frame-outline');
        const tb = svg?.querySelector('.mvs-tbox-line');
        const r = (e) => {
          const b = e?.getBoundingClientRect();
          return b && [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)].join(',');
        };
        return {
          zoom: document.querySelector('.mvs-zoom-btn')?.textContent,
          svgW: svg?.style.width,
          svgTf: svg?.style.transform,
          svg: r(svg),
          pick: r(pk),
          tbox: r(tb),
          vb: svg?.getAttribute('viewBox'),
        };
      });
    console.log('nb0', JSON.stringify(await probe()));
    await p.mouse.move(bx + 30, by + 25);
    await p.keyboard.down('Meta');
    for (let i = 1; i <= 15; i++) {
      await p.mouse.wheel(0, -14);
      await p.waitForTimeout(16);
      if (i % 3 === 0) {
        console.log(`nb${i}`, JSON.stringify(await probe()));
        await p.screenshot({ path: __dirname + `/${KIND}-nb${i}.png` });
      }
    }
    await p.keyboard.up('Meta');
    await p.waitForTimeout(800);
    console.log('nbS', JSON.stringify(await probe()));
    await p.screenshot({ path: __dirname + `/${KIND}-nb-settled.png` });
  }
  if (process.env.LOSE) {
    await p.evaluate(() => window.dispatchEvent(new Event('mvs-gpu-lost')));
    await p.waitForTimeout(1500);
    await p.waitForFunction((n) => +(document.querySelector('.mvs-gl-boards')?.dataset.boards ?? 0) >= n, nBoards, { timeout: 60000 }).catch(() => {});
    const after = await p.evaluate(() => ({
      canvas: document.querySelector('.mvs-canvas')?.dataset.glBackend,
      art: [...document.querySelectorAll('.mvs-gl-art')].map((c) => c.dataset.backend),
      boards: document.querySelector('.mvs-gl-boards')?.dataset.boards,
      dots: [...document.querySelectorAll('.mvs-gl-handles, .mvs-gl-lines')].map((c) => c.dataset.dots ?? c.dataset.lines),
    }));
    console.log('lost', JSON.stringify(after));
    await p.screenshot({ path: __dirname + `/${KIND}-lost.png` });
  }
  if (process.argv[4] === 'open') {
    console.log(JSON.stringify({ errors, gpuNotes: gpuNotes.slice(0, 10) }));
    await b.close();
    return;
  }
  await p.waitForTimeout(6000);
  out.gpu = await p.evaluate(() => {
    const g = document.createElement('canvas').getContext('webgl2');
    const e = g?.getExtension('WEBGL_debug_renderer_info');
    return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : null;
  });
  const want = ''.split(',').filter(Boolean);
  const run = async (name, work) => {
    if (want.length && !want.includes(name)) return;
    await p.evaluate(() => {
      __long.length = 0;
      window.__f = [];
      let was = performance.now();
      window.__on = true;
      const f = (t) => {
        __f.push(t - was);
        was = t;
        if (window.__on) requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    });
    await cdp.send('Profiler.start');
    const t0 = Date.now();
    await work();
    await p.waitForTimeout(300);
    const ms = Date.now() - t0;
    const { profile } = await cdp.send('Profiler.stop');
    const self = {},
      by = new Map(profile.nodes.map((n) => [n.id, n])),
      kids = new Map();
    for (const n of profile.nodes) for (const c of n.children ?? []) kids.set(c, n.id);
    const incl = {};
    profile.samples.forEach((id, i) => {
      const d = profile.timeDeltas[i] / 1000;
      const nm = (n) => n.callFrame.functionName + ' ' + n.callFrame.url.split('/').pop().slice(0, 30) + ':' + n.callFrame.lineNumber;
      const n = by.get(id);
      if (/\(idle\)|\(program\)/.test(n.callFrame.functionName)) return;
      self[nm(n)] = (self[nm(n)] ?? 0) + d;
      const seen = new Set();
      for (let x = id; x; x = kids.get(x)) {
        const k = nm(by.get(x));
        if (!seen.has(k)) {
          seen.add(k);
          incl[k] = (incl[k] ?? 0) + d;
        }
      }
    });
    const top = (o, n) =>
      Object.entries(o)
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([k, v]) => Math.round(v) + ' ' + k);
    const r = await p.evaluate(() => {
      window.__on = false;
      const f = __f.slice(1).sort((a, b) => a - b);
      return {
        frames: f.length,
        mid: Math.round(f[f.length >> 1]),
        p95: Math.round(f[Math.floor(f.length * 0.95)]),
        worst: Math.round(f[f.length - 1]),
        long: [...__long],
      };
    });
    console.log('\n== ' + name, ms, JSON.stringify(r));
    console.log(' self', top(self, 9).join(' | '));
    console.log(
      ' incl',
      top(incl, 60)
        .filter((x) => !/node_modules_next|\(root\)|node_modules_0sj| run :/.test(x))
        .join(' | '),
    );
  };
  const X = 860,
    Y = 480;
  await p.mouse.move(X, Y);
  const bcdp = await b.newBrowserCDPSession();
  const { execSync } = require('child_process');
  const gpuMB = async () => {
    const { processInfo } = await bcdp.send('SystemInfo.getProcessInfo');
    const g = processInfo.find((x) => x.type === 'GPU');
    return Math.round(+execSync('ps -o rss= -p ' + g.id).toString() / 1024);
  };

  await p.evaluate(() => {
    const c = document.querySelector('.mvs-gl-boards'),
      pt = c?.painter;
    window.__t = [];
    if (pt) {
      const o = pt.tick;
      pt.tick = function (v) {
        const t = performance.now();
        const r = o.call(this, v);
        __t.push(performance.now() - t);
        return r;
      };
    }
  });
  const area = () =>
    p.evaluate(() => {
      const d = devicePixelRatio,
        vw = innerWidth,
        vh = innerHeight;
      let img = 0,
        ni = 0,
        blank = 0,
        page = 0;
      const c = document.querySelector('.mvs-gl-boards');
      for (const m of document.querySelectorAll('.mvs-frame-other img')) {
        ni++;
        if (getComputedStyle(m).willChange === 'transform') img += m.offsetWidth * d * m.offsetHeight * d * 4;
      }
      for (const f of document.querySelectorAll('.mvs-frame-other')) {
        const r = f.getBoundingClientRect();
        if (r.right < 0 || r.left > vw || r.bottom < 0 || r.top > vh) continue;
        if (f.querySelector('img')) page++;
        else if (f.querySelector('span[aria-hidden]')) blank++;
      }
      return {
        boards: document.querySelectorAll('.mvs-frame-other').length,
        onCard: c?.dataset.boards,
        blank,
        pageDrawn: page,
        imgs: ni,
        imgLayerMB: Math.round(img / 1e6),
        canvasMB: c ? Math.round((c.width * c.height * 4) / 1e6) : 0,
        ...c?.painter?.stats,
        zoom: document.querySelector('.mvs-app')?.innerText.match(/\d+%/)?.[0],
      };
    });
  const say = async (n) => console.log(n, JSON.stringify(await area()), 'gpu MB', await gpuMB());
  if (process.env.OPEN) {
    await p.mouse.click(X, Y);
    await p.waitForTimeout(1500);
    await p.keyboard.press('Escape');
    console.log(
      'open',
      await p.evaluate(() => {
        const svg = document.querySelector('svg.mvs-canvas');
        return JSON.stringify({
          name: document.querySelector('.mvs-world > .mvs-frame-label')?.textContent,
          art: svg?.dataset.glArt,
          backend: svg?.dataset.glBackend,
          paths: svg?.querySelectorAll('path').length,
        });
      }),
    );
  }
  // HOVER=1: the pointer moves over the open drawing first, as a hand on a trackpad does, so the hit areas and the
  // hover outline are there while zooming (a recording stuttered only with those on).
  if (process.env.HOVER) {
    for (let i = 0; i < 8; i++) {
      await p.mouse.move(X - 40 + i * 10, Y - 30 + i * 8);
      await p.waitForTimeout(40);
    }
    await p.waitForTimeout(300);
    console.log(
      'hover',
      await p.evaluate(() =>
        JSON.stringify({
          hits: document.querySelectorAll('.mvs-hits > *').length,
          paths: document.querySelectorAll('svg.mvs-canvas path').length,
          outlines: document.querySelector('.mvs-gl-outlines')?.dataset.lines,
        }),
      ),
    );
  }
  await say('start');
  await p.screenshot({ path: __dirname + `/${KIND}-start.png` });
  const moveIt = async (tag, n, dx, dy, zoom, shot) => {
    await p.evaluate(() => {
      window.__loaf = [];
      performance.clearMeasures();
      __long.length = 0;
      __t.length = 0;
      window.__f = [];
      let was = performance.now();
      window.__on = true;
      const f = (t) => {
        __f.push(t - was);
        was = t;
        if (__on) requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    });
    if (zoom) await p.keyboard.down('Meta');
    for (let i = 0; i < n; i++) {
      await p.mouse.wheel(dx, dy);
      await p.waitForTimeout(8);
      if (shot && i === (((n * 2) / 3) | 0)) await p.screenshot({ path: __dirname + `/${KIND}-${tag}-mid.png` });
    }
    if (zoom) await p.keyboard.up('Meta');
    const r = await p.evaluate(() => {
      __on = false;
      const s = (a) => a.sort((x, y) => x - y),
        q = (a, k) => +(a[Math.min(a.length - 1, Math.floor(a.length * k))] ?? 0).toFixed(1);
      const f = s(__f.slice(1)),
        t = s([...__t]);
      return { frames: f.length, mid: q(f, 0.5), p95: q(f, 0.95), worst: q(f, 1), drawMid: q(t, 0.5), drawWorst: q(t, 1), long: [...__long] };
    });
    console.log((shot ? '(pictures) ' : '') + tag, JSON.stringify(r));
    if (process.env.LOAF)
      console.log(
        ' measures',
        JSON.stringify(
          await p.evaluate(() =>
            performance
              .getEntriesByType('measure')
              .filter((m) => m.name.startsWith('studio'))
              .map((m) => m.name.slice(7) + ' ' + Math.round(m.duration)),
          ),
        ),
      );
    if (process.env.LOAF)
      console.log(
        ' loaf',
        JSON.stringify(
          await p.evaluate(() => {
            const l = window.__loaf.filter((e) => e.d >= 40);
            window.__loaf = [];
            return l;
          }),
        ),
      );
    await say('   ');
  };
  const shot = process.argv[4] === 'shot';
  if (process.env.DEEP) {
    for (let r = 0; r < 3; r++) {
      await moveIt('deep' + r, 40, 0, -14, true, true);
    }
    await p.waitForTimeout(1000);
    await p.screenshot({ path: __dirname + `/${KIND}-deep-settled.png` });
    await say('deep');
    await moveIt('deepout', 120, 0, 14, true, true);
    await b.close();
    return;
  }
  /** Runs `fn` under the CPU profiler and prints where the time went (self and inclusive, by function). */
  await moveIt('in', 40, 0, -14, true, shot);
  await p.waitForTimeout(shot ? 1200 : 200);
  if (shot) await p.screenshot({ path: __dirname + `/${KIND}-in-settled.png` });
  // (PROF=first with prof: the first pan is the one profiled, where new artboards come into view.)
  if (process.argv[4] === 'prof' && process.env.PROF === 'first') await profiled(() => moveIt('pan', 40, 25, 15, false, shot));
  else await moveIt('pan', 40, 25, 15, false, shot);
  await moveIt('panback', 40, -25, -15, false);
  await moveIt('out', 40, 0, 14, true, shot);
  await moveIt('in2', 40, 0, -14, true);
  await moveIt('out2', 40, 0, 14, true);
  await p.waitForTimeout(800);
  await say('settled');
  if (process.argv[4] === 'prof' && process.env.PROF !== 'first')
    await profiled(() => (process.env.PROF === 'pan' ? moveIt('prof', 40, 25, 15, false) : moveIt('prof', 40, 0, -14, true)));
  await p.screenshot({ path: __dirname + `/${KIND}-end.png` });
  console.log(JSON.stringify({ gpu: out.gpu, errors, gpuNotes: gpuNotes.slice(0, 10) }));
  await b.close();
})().catch((e) => {
  console.error('FAIL', e.message.slice(0, 700));
  process.exit(1);
});
