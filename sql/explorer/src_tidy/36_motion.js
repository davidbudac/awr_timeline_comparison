/* Motion: what a row was before a change and how it gets to where it is now.
   A render replaces the markup; snap() reads the old places first, play()
   lets every row travel from them.  Transforms and opacity only.
   prefers-reduced-motion: nothing moves. */
const MOTION = (function () {
  const EASE = 'cubic-bezier(.3,.7,.2,1)', $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden;
  const inview = (b, m = 200) => b.bottom > -m && b.top < window.innerHeight + m;
  const anim = (e, k, o) => e.animate(k, Object.assign({ duration: 340, easing: EASE, fill: 'backwards' }, o));

  /* the marks of one row: the dot, its line, its label, its bar, its numbers */
  const attr = (e, a) => e ? +e.getAttribute(a) : null;
  function marks(e) {
    const c = e.querySelector(':scope > .gd circle.now'), t = e.querySelector(':scope > .gd text.cg'), b = e.querySelector(':scope > .ad .wf u i');
    return { x: attr(c, 'cx'), tx: attr(t, 'x'), an: t && t.getAttribute('text-anchor'), bar: b && [parseFloat(b.style.left), parseFloat(b.style.width)], txt: $$(':scope > .n', e).map((n) => n.textContent) };
  }
  function snap() {
    const m = new Map();
    if (calm()) return { m, anchor: null };
    let anchor = null;
    for (const e of $$('#body [data-key], #tail [data-key], #side [data-key]')) {
      const b = e.getBoundingClientRect(), see = inview(b);
      m.set(e.dataset.key, Object.assign({ y: b.top + window.scrollY, x0: b.left, see, row: e.classList.contains('r') }, see ? marks(e) : {}));
    }
    /* what the eye is on stays where it is: the first section that reaches into the page */
    if (window.scrollY > 300) for (const s of $$('main section[id]')) { const b = s.getBoundingClientRect(); if (b.top < 260 && b.bottom > 140) anchor = { id: s.id, top: b.top }; }
    return { m, anchor };
  }
  function travel(e, o, delay) {
    const n = marks(e), z = zero(e), go = { delay };
    if (n.x != null && o.x != null && Math.abs(o.x - n.x) > .5) {
      anim(e.querySelector('.gd circle.now'), [{ transform: 'translateX(' + (o.x - n.x) + 'px)' }, { transform: 'none' }], Object.assign({ duration: 460 }, go));
      const p = e.querySelector('.gd path.st');
      if (p && Math.abs(n.x - z) > 1) { p.style.transformOrigin = z + 'px 0'; anim(p, [{ transform: 'scaleX(' + (o.x - z) / (n.x - z) + ')' }, { transform: 'none' }], Object.assign({ duration: 460 }, go)); }
      const t = e.querySelector('.gd text.cg');
      if (t) anim(t, o.an === n.an && o.tx != null ? [{ transform: 'translateX(' + (o.tx - n.tx) + 'px)' }, { transform: 'none' }] : [{ opacity: 0 }, { opacity: 1 }], Object.assign({ duration: 460 }, go));
    }
    const b = e.querySelector(':scope > .ad .wf u i');
    if (b && o.bar && n.bar && (o.bar[0] !== n.bar[0] || o.bar[1] !== n.bar[1])) anim(b, [{ left: o.bar[0] + '%', width: o.bar[1] + '%' }, { left: n.bar[0] + '%', width: n.bar[1] + '%' }], Object.assign({ duration: 460 }, go));
    $$(':scope > .n', e).forEach((x, i) => { if (o.txt && o.txt[i] !== undefined && o.txt[i] !== n.txt[i]) flip(x); });
  }
  const zero = (e) => { const g = e.closest('main'); return g ? parseFloat(getComputedStyle(g).getPropertyValue('--x0')) || 0 : 0; };
  const flip = (x) => calm() ? null : anim(x, [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], { duration: 280 });

  function play(s, o = {}) {
    if (s && s.anchor) { const e = document.getElementById(s.anchor.id); if (e) window.scrollBy(0, e.getBoundingClientRect().top - s.anchor.top); }
    if (!s || calm()) return;
    const es = $$('#body [data-key], #tail [data-key], #side [data-key]').map((e) => [e, e.getBoundingClientRect(), s.m.get(e.dataset.key)]);
    let fresh = 0;
    for (const [e, b, p] of es) {
      if (!inview(b)) continue;
      if (!p) { if (!e.closest('.open,.sub') || o.fresh) anim(e, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { delay: Math.min(300, fresh++ * 22) }); continue; }
      const dy = p.y - (b.top + window.scrollY), dx = p.x0 - b.left;
      if ((Math.abs(dy) > 1 || Math.abs(dx) > 1) && p.see) anim(e, [{ transform: 'translate(' + (e.closest('#side') ? 0 : dx) + 'px,' + dy + 'px)', zIndex: 1 }, { transform: 'none', zIndex: 1 }], { duration: 380 });
      else if (Math.abs(dy) > 1) anim(e, [{ opacity: 0 }, { opacity: 1 }]);
      if (p.see && p.row && e.classList.contains('r')) travel(e, p, 0);
    }
  }

  /* an opened row unrolls, a closed one rolls up */
  const body_of = (b) => { const n = b.nextElementSibling; return n && n.matches('.open,.sub,.all') ? n : null; };
  function unroll(key) {
    const b = $$('main [data-key]').find((e) => e.dataset.key === key), n = b && body_of(b);
    if (!n || calm()) return;
    const h = n.offsetHeight;
    n.style.overflow = 'clip';
    anim(n, [{ height: 0, opacity: 0 }, { height: h + 'px', opacity: 1 }], { duration: Math.min(420, 220 + h / 5) }).onfinish = () => { n.style.overflow = ''; };
    const t = b.querySelector('.tw path');
    if (t) anim(t, [{ transform: 'rotate(0deg)' }, { transform: 'rotate(90deg)' }], { duration: 240 });
  }
  function rollup(b, then) {
    const n = body_of(b);
    if (!n || calm()) return then();
    n.style.overflow = 'clip';
    const t = b.querySelector('.tw path');
    if (t) anim(t, [{ transform: 'rotate(90deg)' }, { transform: 'rotate(0deg)' }], { duration: 200, fill: 'both' });
    anim(n, [{ height: n.offsetHeight + 'px', opacity: 1 }, { height: 0, opacity: 0 }], { duration: 200, fill: 'both' }).onfinish = then;
  }

  /* the first time a section comes into view its dots leave the normal line */
  const seen = new Set();
  let io = null, wait = new Map();
  function first(root, z) {
    if (calm() || !window.IntersectionObserver) return;
    if (io) io.disconnect();
    for (const a of [...wait.values()].flat()) a.finish();
    wait = new Map();
    io = new IntersectionObserver((es) => { for (const q of es) if (q.isIntersecting) { seen.add(q.target.id); io.unobserve(q.target); for (const a of wait.get(q.target) || []) a.play(); wait.delete(q.target); } }, { rootMargin: '0px 0px -12% 0px' });
    for (const s of $$('section[id]', root)) {
      if (seen.has(s.id)) continue;
      const list = [];
      $$('.r', s).slice(0, 14).forEach((e, i) => {
        const n = marks(e), o = { duration: 620, delay: i * 38 };
        if (n.x == null || Math.abs(n.x - z) < 3) return;
        const p = e.querySelector('.gd path.st'), t = e.querySelector('.gd text.cg');
        list.push(anim(e.querySelector('.gd circle.now'), [{ transform: 'translateX(' + (z - n.x) + 'px)' }, { transform: 'none' }], o));
        if (p) { p.style.transformOrigin = z + 'px 0'; list.push(anim(p, [{ transform: 'scaleX(0)' }, { transform: 'none' }], o)); }
        if (t) list.push(anim(t, [{ opacity: 0, transform: 'translateX(' + (z - n.x) * .6 + 'px)' }, { opacity: 1, transform: 'none' }], o));
        const b = e.querySelector('.ad .wf u i');
        if (b) { b.style.transformOrigin = '0 0'; list.push(anim(b, [{ transform: 'scaleX(0)' }, { transform: 'none' }], o)); }
      });
      $$('.qa [data-draw]', s).forEach((e, i) => list.push(anim(e, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 800, delay: i * 90 })));
      if (!list.length) continue;
      for (const a of list) a.pause();
      wait.set(s, list);
      io.observe(s);
    }
  }
  window.addEventListener('beforeprint', () => { for (const a of document.getAnimations()) a.finish(); });

  /* the line under the pressed one of a group glides to the next */
  const at_ = new WeakMap();
  function ink(box, cut) {
    if (!box) return;
    const b = box.querySelector('[aria-pressed=true], .on');
    let i = box.querySelector(':scope > .ink');
    if (!i) { i = document.createElement('i'); i.className = 'ink'; box.append(i); }
    if (!b) { i.style.opacity = 0; return; }
    const cs = box.classList.contains('segm') ? null : getComputedStyle(b), pl = cs ? parseFloat(cs.paddingLeft) : 0, pr = cs ? parseFloat(cs.paddingRight) : 0, x = b.offsetLeft + pl, y = b.offsetTop, w = b.offsetWidth - pl - pr, h = b.offsetHeight, o = at_.get(box);
    i.style.cssText = 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px';
    if (o && !cut && !calm() && (o[0] !== x || o[1] !== w)) i.animate([{ left: o[0] + 'px', width: o[1] + 'px' }, { left: x + 'px', width: w + 'px' }], { duration: 260, easing: EASE });
    at_.set(box, [x, w]);
  }
  /* rows one after the other: a switched view */
  function enter(root) { if (!calm()) $$('.r, .cl, .cap, .ruler', root).filter((e) => inview(e.getBoundingClientRect(), 0)).slice(0, 60).forEach((e, i) => anim(e, [{ opacity: 0, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { delay: Math.min(420, i * 14), duration: 300 })); }
  return { snap, play, unroll, rollup, first, ink, flip, enter, calm, EASE };
})();
