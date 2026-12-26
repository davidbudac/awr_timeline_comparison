"""
The Python twin of sql/lib/pack.plsql and of the table writer in
sql/lib/ix_put.plsql: packs a page, or the tables of an explorer data part,
into one HTML element.  The formats are described in those two files; which
form a column takes is read from the ix_tab and ix_cum calls in
sql/explorer/*.sql, so it cannot differ from the real report.

    page(text)                 the element "awr-page", as pack_page.sql prints it
    data(part, tsv)            the element of a data part, from its tables as
                               text (parts.py: Parts.table)
    library(js)                the element "awr-lib": run_awr_trend.sh pack_lib
    read(html)                 the page of a report file as plain HTML
    unpack(html)               the file with its elements unzipped, to compare:
                               two zlib builds pack differently
"""
from __future__ import annotations

import glob
import gzip
import re
from fractions import Fraction

from . import chrome

PAGE, MIN = 32000, 40           # pk_page, pk_min
LARGE = 10 ** 14                 # ix_large: the page counts in doubles
ANCHOR = re.compile(r'[ \n"(]')
ABC = [chr(c) for c in range(32, 127) if c != 60]


class Pack:
    """pk_new, pk_num, pk_text, pk_close"""

    def __init__(self):
        self.txt, self.cols, self.x = [], [], []
        for _ in range(4):
            self.new()

    def new(self) -> int:
        self.cols.append((bytearray(), []))
        return len(self.cols) - 1

    def exc(self, c: int, v) -> None:
        self.cols[c][0].append(0x10)
        self.x.append((c, str(v)))

    def num(self, c: int, n) -> None:
        a, b = self.cols[c]
        if n is None:
            a.append(0xF0)
        elif n != int(n) or n < 0 or n >= 1 << 64:
            self.exc(c, n)
        else:
            h = "%X" % int(n)
            if len(h) == 16 and h[0] == "0":
                raise ValueError(h)
            a.append((len(h) - 1) << 4 | int(h[0], 16))
            b.append(h[1:])

    def text(self, s: str) -> None:
        self.txt.append(s)

    def squeeze(self, s: str) -> str:
        """the text without its repeats: columns 1 to 3"""
        at, out, last_d, since = {}, [], 0, 0
        for v0 in range(0, len(s), PAGE):
            end = min(len(s), v0 + PAGE)
            p = start = v0
            for a in ANCHOR.finditer(s, v0, end):
                a = a.end()
                if a + MIN > end:
                    break
                if a < p:
                    continue
                k = s[a:a + MIN]
                o = at.get(k)
                at[k] = a
                if o is None:
                    continue
                d, first = a - o, o // PAGE * PAGE
                m, n = min(end - a, min(len(s), first + PAGE) - o), MIN
                while n + 64 <= m and s[o + n:o + n + 64] == s[a + n:a + n + 64]:
                    n += 64
                while n < m and s[o + n] == s[a + n]:
                    n += 1
                b = 0
                while a - b > start and o - b > first and s[o - b - 1] == s[a - b - 1]:
                    b += 1
                out.append(s[start:a - b])
                self.num(1, since + a - b - start)
                self.num(2, 0 if d == last_d else d)
                self.num(3, n + b - MIN)
                since, last_d = 0, d
                p = start = a + n
            out.append(s[start:end])
            since += end - start
        return "".join(out)

    def bytes(self) -> bytes:
        s = "".join(self.txt)

        def number(m):
            r = m[0].lstrip("0")
            if len(r) < 4:
                return m[0]
            self.num(0, int(r))
            return m[0][:len(m[0]) - len(r)] + "\x01"
        t = re.sub(r"\d{4,15}", number, self.squeeze(s)).encode("ascii")
        out, dir_ = [t], [len(s), len(t)]
        for a, b in self.cols:
            h = "".join(b)
            z = bytes.fromhex(h + "0" * (len(h) % 2))
            out += [bytes(a), z]
            dir_ += [len(a), len(z)]
        d = " ".join(map(str, dir_))
        return b"".join(out) + f"{d}{len(d):08d}".encode()

    def element(self, id_: str) -> str:
        z = gzip.compress(self.bytes(), 9, mtime=0)
        return element(id_, z)


def element(id_: str, z: bytes) -> str:
    """base 94: 9 bytes are 11 characters"""
    two = [a + b for a in ABC for b in ABC]
    out = [f'<script type="text/plain" class="awr-z" id="{id_}" data-n="{len(z)}">']
    for i in range(0, len(z), 16380):
        r = z[i:i + 16380]
        r += b"\0" * (-len(r) % 9)
        o = []
        for j in range(0, len(r), 9):
            x, d = int.from_bytes(r[j:j + 9], "big"), []
            for _ in range(5):
                x, y = divmod(x, 8836)
                d.append(two[y])
            o.append(ABC[x] + "".join(reversed(d)))
        out.append("".join(o) + ".")
    return "\n".join(out + ["</script>"])


def _unzip(el: str) -> bytes:
    """what a packed element holds"""
    n, body = re.match(r'<script [^>]*data-n="(\d+)">([^<]*)</script>', el).groups()
    val = {c: i for i, c in enumerate(ABC)}
    out = []
    for line in body.split("\n"):
        for p in range(0, len(line) - 10, 11):
            x = 0
            for c in line[p:p + 11]:
                x = x * 94 + val[c]
            out.append(x.to_bytes(9, "big"))
    return gzip.decompress(b"".join(out)[:int(n)])


def _column(a: bytes, b: bytes) -> list:
    """the numbers of a column; those of the text have no exceptions"""
    h, p, out = b.hex(), 0, []
    for t in a:
        n = t >> 4
        out.append(int("%x" % (t & 15) + h[p:p + n], 16))
        p += n
    return out


def _text(u: bytes) -> str:
    """the text of an unzipped element: js_unpack.js text()"""
    dir_ = [int(x) for x in u[-8 - int(u[-8:]):-8].split()]
    p, cols = dir_[1], []
    for i in range(2, 10, 2):
        cols.append(_column(u[p:p + dir_[i]], u[p + dir_[i]:p + dir_[i] + dir_[i + 1]]))
        p += dir_[i] + dir_[i + 1]
    num = iter(cols[0])
    s = re.sub(b"\x01", lambda _m: b"%d" % next(num), u[:dir_[1]])
    out, i, d = bytearray(), 0, 0
    for r, d0, m in zip(*cols[1:]):
        out += s[i:i + r]
        i, d, m = i + r, d0 or d, m + MIN
        while m:                                # a stretch may run into its own copy
            x = out[len(out) - d:][:m]
            out += x
            m -= len(x)
    return (out + s[i:]).decode("ascii")


ELEMENT = re.compile(r'<script type="text/plain" class="awr-z" id="([\w-]+)"[^<]*</script>')


def _esc(m) -> str:
    """ASCIISTR"""
    h = m[0].encode("utf-16-be").hex().upper()
    return "".join("\\" + h[i:i + 4] for i in range(0, len(h), 4))


def page(text: str) -> str:
    """pack_page.sql: blanks at line ends go, what is not ASCII is escaped; the
    machine-readable result and the verdict once more behind the element"""
    p, text = Pack(), re.sub(r" +$", "", text, flags=re.M)
    p.text(re.sub(r"[^\x02-\x7f]|\\", _esc, text))
    plain = re.findall(r'^<script type="application/json" id="awr-findings">(?s:.*?)</script>$|^<h1 class="verdict.*', text, re.M)
    return "\n".join([p.element("awr-page")] + ["<template>%s</template>" % x if x[1] == "h" else x for x in plain])


def library(js: bytes) -> str:
    return element("awr-lib", gzip.compress(js, 9, mtime=0))


def read(html: str) -> str:
    el = next(m[0] for m in ELEMENT.finditer(html) if m[1] == "awr-page")
    return unesc(_text(_unzip(el)))


def unpack(html: str) -> str:
    return ELEMENT.sub(lambda m: f"[{m[1]}]" + _unzip(m[0]).decode("latin-1"), html)


# ---- the tables of a data part: ix_put.plsql ------------------------------
def zz(n):
    """pk_zz; a fraction has no such form and stays one"""
    return Fraction(1, 2) if n != int(n) else -2 * n - 1 if n < 0 else 2 * n


def kinds() -> dict:
    """table -> (kind of t, [(column, kind)]) as the extractor's calls name them"""
    out = {}
    for f in sorted(glob.glob(chrome.sql_path("sql/explorer/[0-9]*.sql"))):
        with open(f, encoding="utf-8") as fh:
            src = fh.read()
        v = re.search(r"ix_tab\(p_name, '([^']*)'", src)
        for call, name, cols in re.findall(r"(ix_tab|ix_cum|gauge)\('([\w:]+)',\s*'([^']*)'", src):
            out[name.partition(":")[0]] = (name, v[1] if call == "gauge" else cols)
    return out


class Tables(Pack):
    """ix_tab for every table of a part; see ix_put.plsql for the kinds"""

    def __init__(self):
        super().__init__()
        self.ref, self.pos, self.ev, self.sums, self.late = {}, {}, {}, {}, []

    def table(self, name: str, spec: str, rows, err=None, note: str = "") -> None:
        """rows: (group, di, t, [text of each column])"""
        name, _, tk = name.partition(":")
        cols = [c.partition(":") for c in spec.split(",")]
        cols = [(c, k[:1], k[1:]) for c, _, k in cols]
        n0 = len(self.x)
        S, D, N, F, T, R = (self.new() for _ in range(6))
        at = []                                     # the columns' first packed column
        for _c, k, _a in cols:
            at.append(None if k == "x" else self.new())
            if k in ("f", "p"):
                self.new()
        texts, groups = [[] for _ in cols], []
        g0 = d0 = t0 = None
        segs = n = 0
        above, qs, ref0 = [0] * len(cols), [], 0
        where = {}
        for g, di, t, v in rows:
            if g != g0 or not groups:
                if groups:
                    self.num(S, segs)
                    self.num(N, n)
                g0, d0, segs = g, None, 0
                f = g.split("\t")
                if "r" in tk:
                    j = self.ref.get(f[0])
                    self.num(R, 0 if j is None else zz(j - ref0) + 1)
                    if j is not None:
                        ref0 = j
                        f[0] = ""
                elif name == "sqli":
                    self.ref[f[0]] = len(self.ref) + 1
                groups.append("\t".join(f))
            if di != d0:
                if d0 is not None:
                    self.num(N, n)
                self.num(D, di)
                segs += 1
                d0, n, t0 = di, 0, None
                before = {}
                key = (g.split("\t")[0], di)
                ev = self.pos.get(key, {}) if "v" in tk else None
                p = -1
            # t
            hit = None
            if tk[:1] == "a":
                self.num(F, t)
            elif tk[:1] == "v":
                hit = ev.get(t)
                if hit is None:
                    self.num(T, 0)
                    self.num(F, t - (t0 or 0))
                else:
                    self.num(T, hit[0] - p)
                    p = hit[0]
            elif t0 is None:
                self.num(F, t)
            else:
                self.num(T, t - t0)
            t0 = t
            # the values
            x = [None] * len(cols)
            for i, (c, k, a) in enumerate(cols):
                s = v[i] if i < len(v) else ""
                if k == "x":
                    texts[i].append(s)
                    continue
                C = at[i]
                if s == "":
                    if k != "h":
                        self.num(C, None)
                    continue
                if k == "m":
                    y = minutes(s)
                    self.num(C, zz(y - above[i]))
                    above[i] = y
                    continue
                if k in ("f", "p"):
                    self.decimal(C, s, k, qs, x[int(a) - 1] if a else None)
                    continue
                y = x[i] = int(s) if s.lstrip("-").isdigit() else Fraction(s)
                j = int(a or 0) - 1
                z = y
                if (abs(y) > LARGE or y != int(y)) and k not in ("", '"', "c", "h"):
                    z = -1
                elif k == "d":
                    z = zz(y - above[j if a else i])
                elif k == "z":
                    z = zz(y - (x[j] if j >= 0 else t))
                elif k == "e":
                    z = 0 if y == x[j] else y + 1
                elif k == "r":
                    q = before.get(x[0])
                    if q and q[j] and x[j] and q[i] is not None:
                        z = zz(y - (q[i] * x[j] + q[j] // 2) // q[j])
                elif k == "c":
                    continue                        # below, when the row is complete
                elif k in ("s", "k"):
                    z = self.pos.get(("sqlp", g) if k == "s" else ("env", ""), {}).get(y, [-1])[0]
                elif k == "h":                      # at the end of the part
                    if not whole(y):
                        self.x.append((C, s))
                    continue
                elif k == "b" and hit:
                    z = zz(y - hit[int(a)])
                self.num(C, z) if z == int(z) and z >= 0 else self.exc(C, s)
            for i, (c, k, a) in enumerate(cols):
                if k == "c" and x[i] is not None:       # ela, cpu, io, app, cc, cl
                    o = [x[i - 1], *x[i + 1:i + 5]]
                    z = None if None in o else zz(o[0] - sum(o[1:]) - x[i])
                    self.num(at[i], z) if z is not None and z == int(z) else self.exc(at[i], v[i])
                if x[i] is not None and x[i] == int(x[i]) and abs(x[i]) <= LARGE:
                    above[i] = x[i]
            if x and x[0] is not None:
                before[x[0]] = x
            # what later tables look up
            if name == "ev":
                r = self.pos.setdefault(key, {})
                bg = (None, None) if x[0] is None else (x[0] - x[2], x[1] - x[3])
                r[t] = [len(r), bg[0] or 0, bg[1] or 0, x[0], 0]
                self.late.append((at[0], r[t]))
            elif name == "hist" and hit and whole(x[0]):
                hit[4] += x[0]
            elif name == "sqlp":
                self.pos.setdefault(("sqlp", g), {})[t] = [len(self.pos.get(("sqlp", g), {}))]
            elif name == "env":
                self.pos.setdefault(("env", ""), {})[t] = [len(self.pos.get(("env", ""), {}))]
            n += 1
        if groups:
            self.num(S, segs)
            self.num(N, n)
        ex = self.x[n0:]
        del self.x[n0:]
        self.text(f"#{name}:{tk}\t{spec}\t{len(groups)}\t{len(ex)}\t{','.join(map(str, qs))}\t{err or ''}\t{note}\n")
        for g in groups:
            self.text(g + "\n")
        for c, v in ex:
            self.text(f"{c + 1}\t{v}\n")
        for (c, k, a), t in zip(cols, texts):
            if k == "x":
                self.text("".join(y + "\n" for y in t))

    def decimal(self, C, s, k, qs, base) -> None:
        dp = len(s.partition(".")[2])
        m = int(s.replace(".", ""))
        if base is not None:
            self.num(C, dp)
            self.num(C + 1, zz(m - base * 10 ** dp))
            return
        if m < 0 or dp > 29:
            self.exc(C, s)
            return
        v = Fraction(m, 10 ** dp)
        if dp > 5 and v < 10 ** 9:
            if (v * 1024).denominator == 1:
                self.num(C, 16)
                self.num(C + 1, int(v * 1024))
                return
            n = round(v * 60)
            if ora(Fraction(n, 60)) == v:
                self.num(C, 17)
                self.num(C + 1, n)
                return
            if k == "p":
                r = rate(v)
                if r:
                    n, q = r
                    if q not in qs and len(qs) < 220:
                        qs.append(q)
                    if q in qs:
                        self.num(C, 32 + qs.index(q))
                        self.num(C + 1, n)
                        return
        self.num(C, dp if dp < 16 else dp + 2)
        self.num(C + 1, m)

    def close(self, part: str) -> str:
        for c, r in self.late:
            n = r[3]
            if n is None or whole(n):
                self.num(c, n if n is None or not r[4] else zz(n - r[4]))
            else:
                self.cols[c][0].append(0x10)        # table() has written it
        return self.element("awr-part-" + part)


def whole(n) -> bool:
    return n is not None and 0 <= n <= LARGE and n == int(n)


def minutes(s: str) -> int:
    import calendar
    import time
    return calendar.timegm(time.strptime(s, "%Y-%m-%d %H:%M")) // 60


def ora(x: Fraction) -> Fraction:
    """a rate as the view and 10_counters.sql round it"""
    if not x:
        return x
    d, y = 11, x
    if x < 1:
        while y * 10 <= 1:
            y *= 10
            d += 1
    else:
        while y >= 10000:
            y /= 10
            d -= 1
    p = 10 ** d
    return Fraction((x * p * 2 + 1).__floor__() // 2, p)


def rate(v: Fraction):
    """n and q of v = n * 100 / q"""
    a, b = v.numerator, v.denominator * 100
    p0, q0, p1, q1 = 0, 1, 1, 0
    while b:
        k = a // b
        a, b = b, a - k * b
        p0, q0, p1, q1 = p1, q1, k * p1 + p0, k * q1 + q0
        if q1 > 7000:
            return None
        if p1 and ora(Fraction(p1 * 100, q1)) == v:
            k = max(1, (12000 + q1) // (2 * q1))
            return p1 * k, q1 * k
    return None


def parse(tsv: str):
    """the tables of a part's text: (name, columns, rows, error)"""
    for x in ("\n" + tsv).split("\n#")[1:]:
        ls = x.split("\n")
        name, cols = ls[0].split("\t", 1)
        rows, g, d, t, err = [], None, None, 0, None
        for l in ls[1:]:
            if not l:
                continue
            if l[0] == "=":
                g = l[1:]
            elif l[0] == "@":
                d = int(l[1:])
            elif l[0] == "!":
                err = l[1:]
            else:
                a, *v = l.split("\t")
                t = int(a) if a else t + 1
                rows.append((g, d, t, v))
        yield name, cols, [] if err else rows, err


def data(part: str, tsv: str) -> str:
    spec, t = kinds(), Tables()
    order = list(spec)
    for name, _cols, rows, err in sorted(parse(tsv), key=lambda x: order.index(x[0]) if x[0] in order else 99):
        if name == "text":
            sql_text(t, rows)
        else:
            t.table(*spec[name], rows, err)
    return t.close(part)


def unesc(s: str) -> str:
    return re.sub(r"\\([0-9A-F]{4})", lambda m: chr(int(m[1], 16)), s)


def sql_text(t: Tables, rows) -> None:
    """a statement's text in one piece; those that differ in numbers only next to each other"""
    by = {}
    for g, _di, _t, v in rows:
        by.setdefault(g, []).append(v[0])
    key = lambda g: (re.sub(r"\d", "", unesc("".join(by[g]))[:1000]), g)        # noqa: E731
    out = []
    for g in sorted(by, key=key):
        s, n = "".join(by[g]), int(g.split("\t")[1])
        out.append((g.split("\t")[0], 0, 0, ["" if len(unesc(s)) == n else str(n), s]))
    t.table("text:gr", "len,piece:x", out)
