// Steam's BBCode as Discord text: news keeps its formatting as Markdown, while what people wrote is made plain, so neither
// their Markdown nor their tags can dress anything up. What people wrote is escaped whole, once its tags are gone, as pieces
// escaped on their own can still make a link or a mention together

// What Discord could take for formatting: these anywhere but in a web address, and these where a line starts
const MARKS = /(https?:\/\/[^\s<>[\]|\\`*]+)|[\\*_~|`[\]<]/gi;
const STARTS = /^(\s*)(?:([#>+-])|(\d+)(?=[.)]))/gm;
// Every tag Steam writes; anything else in brackets, such as [I think], is what someone typed, and stays
const TAGS = new Set([ 'b', 'i', 'u', 'strike', 's', 'c', 'code', 'noparse', 'spoiler', 'h1', 'h2', 'h3', 'h4', 'h5', 'p', 'url', 'dynamiclink', 'img',
    'previewyoutube', 'video', 'quote', 'list', 'olist', '*', 'table', 'tr', 'th', 'td', 'hr', 'center', 'align', 'expand', 'carousel', 'emoticon' ]);
const TOKEN = /(\[\/?(?:[a-z][a-z0-9]*|\*)(?:=[^\]\n]*| +[a-z_]+=[^\]\n]*)?\])/i;
const IMAGES = 'https://clan.akamai.steamstatic.com/images';
const QUOTEMAX = 200;
// How much of what someone wrote is looked at, far more than is ever shown, so nothing they write can keep the bot busy
const PLAINMAX = 10000;
// Marks an image's place in the text, with characters no text has once they're removed from it
// eslint-disable-next-line no-control-regex
const IMAGE = /\u0001([^\u0002]*)\u0002/;
// Stand for a quote's line and a spoiler's ends until what people wrote is escaped
const QUOTE = '\u0003';
const SPOILER = '\u0004';
const STRONG = { b: '**', i: '*', u: '__', strike: '~~', s: '~~' };
const HEADS = { h1: '# ', h2: '## ', h3: '### ', h4: '### ', h5: '### ' };

module.exports = {
    name: 'bbcode',
    start() {
        return false;
    },

    escape(text) {
        return `${text}`.replace(MARKS, (s, link) => link || `\\${s}`).replace(STARTS, (s, pre, mark, num) => (mark ? `${pre}\\${mark}` : `${pre}${num}\\`));
    },
    // Cut to max characters at a space where there's one near, never leaving half a character, an escape or an open spoiler
    shorten(text, max) {
        if (text.length <= max) return text;
        let cut = text.slice(0, max - 5);
        const space = cut.search(/\s\S*$/);
        if (space > max * 0.8) cut = cut.slice(0, space);
        cut = cut.replace(/[\uD800-\uDBFF]$/, '').replace(/\\+$/, '').trimEnd();
        if ((cut.replace(/\\./g, '').match(/\|\|/g) || []).length % 2) cut += '||';
        return `${cut}...`;
    },
    // What someone wrote, as plain text
    plain(text) {
        const lines = this.convert(`${text || ''}`.slice(0, PLAINMAX), false).trim().split('\n');
        return lines.map(l => (l.startsWith(QUOTE) ? `> ${this.escape(l.slice(1))}` : this.escape(l))).join('\n').replaceAll(QUOTE, '').replaceAll(SPOILER, '||');
    },
    // News as { text, image } parts in order, each part's image coming after its text
    news(text) {
        const parts = [], bits = this.convert(text, true).split(IMAGE);
        for (let i = 0; i < bits.length; i += 2) {
            const part = { text: bits[i].replace(/\n{3,}/g, '\n\n').replace(/^(#{1,3} .*)\n\n/gm, '$1\n').trim(), image: bits[i + 1] };
            if (part.text || part.image) parts.push(part);
        }
        return parts;
    },

    attr(raw) {
        const m = raw.match(/\b(?:src|href)=\s*"?([^"\]\s]*)"?/i) || raw.match(/=\s*"?([^"\]]*)"?/);
        return m ? m[1].trim() : '';
    },
    address(href) {
        if (!/^https?:\/\//i.test(href)) return '';
        return href.replace(/\s/g, '').replace(/[()<>[\]|\\`*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    },
    convert(text, format) {
        const root = { tag: '', out: '', items: [] }, stack = [ root ];
        const top = () => stack[stack.length - 1];
        const close = () => {
            const node = stack.pop();
            this.wrap(node, top(), format);
        };
        // eslint-disable-next-line no-control-regex
        const clean = String(text || '').replace(/\r/g, '').replace(/[\u0001-\u0004]/g, '');
        for (const token of clean.split(TOKEN)) {
            const m = token.match(/^\[(\/?)([a-z][a-z0-9]*|\*)([\s\S]*)\]$/i);
            const tag = m ? m[2].toLowerCase() : '';
            const raw = stack.some(n => n.tag === 'noparse' || n.tag === 'code' || n.tag === 'c');
            const closes = m && m[1] && stack.some(n => n.tag === tag);
            if (!m || !TAGS.has(tag) || (raw && !(closes && top().tag === tag))) {
                top().out += !format || (raw && top().tag !== 'noparse') ? token : this.escape(token);
            }
            else if (m[1]) {
                // closing a tag closes those left open inside it
                if (closes) {
                    while (top().tag !== tag) close();
                    close();
                }
            }
            else if (tag === 'hr') {
                top().out += '\n';
            }
            else {
                // an item ends where the next in its list starts
                if (tag === '*') {
                    const list = stack.findLastIndex(n => n.tag === 'list' || n.tag === 'olist');
                    while (list > 0 && stack.length - 1 > list) close();
                }
                stack.push({ tag, attr: this.attr(m[3]), out: '', items: [] });
            }
        }
        while (stack.length > 1) close();
        return root.out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    },
    // Adds a closed tag's text to the one it's in
    wrap(node, parent, format) {
        const { tag, out } = node, inner = out.trim();
        if (tag === 'img') {
            const href = this.address((node.attr || out.replace(/\\/g, '').trim()).replace('{STEAM_CLAN_IMAGE}', IMAGES));
            if (format && href) parent.out += `\u0001${href}\u0002`;
        }
        else if (tag === 'previewyoutube') {
            const id = node.attr.split(';')[0];
            if (/^[\w-]+$/.test(id)) parent.out += `\nhttps://www.youtube.com/watch?v=${id}\n`;
        }
        else if (tag === 'url' || tag === 'dynamiclink') {
            const href = this.address(node.attr || out.replace(/\\/g, '').trim());
            const same = s => s.replace(/\\/g, '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
            // an image inside a link stays an image
            if (!href || IMAGE.test(out)) parent.out += out;
            else if (!inner || same(inner) === same(href)) parent.out += href;
            else parent.out += format ? `[${inner.replace(/\s*\n\s*/g, ' ')}](${href})` : `${inner} (${href})`;
        }
        else if (tag === 'quote') {
            const who = node.attr.split(';')[0];
            const lines = format ? inner : this.shorten(inner.split('\n').filter(l => !l.startsWith(QUOTE)).join('\n').replace(/\n{2,}/g, '\n').trim(), QUOTEMAX);
            parent.out += `\n${`${who ? `${format ? this.escape(who) : who}: ` : ''}${lines}`.split('\n').map(l => `${format ? '> ' : QUOTE}${l}`).join('\n')}\n`;
        }
        else if (tag === '*') {
            const item = inner.replace(/\n{2,}/g, '\n').replace(/\n/g, '\n  ');
            if (parent.tag === 'list' || parent.tag === 'olist') parent.items.push(item);
            else parent.out += `\n- ${item}`;
        }
        else if (tag === 'list' || tag === 'olist') {
            const lines = node.items.map((item, i) => `${tag === 'olist' ? `${i + 1}.` : '-'} ${item}`);
            if (inner) lines.unshift(inner);
            parent.out += `\n${lines.join('\n')}\n\n`;
        }
        else if (tag === 'td' || tag === 'th') {
            parent.items.push(inner.replace(/\s*\n\s*/g, ' '));
        }
        else if (tag === 'tr') {
            parent.out += `\n${node.items.join(' | ') || inner}`;
        }
        else if (tag === 'table') {
            parent.out += `\n${inner}\n`;
        }
        else if (tag === 'spoiler') {
            parent.out += inner ? `${format ? '||' : SPOILER}${inner}${format ? '||' : SPOILER}` : '';
        }
        else if (tag === 'p') {
            parent.out += `${out}${format ? '\n\n' : '\n'}`;
        }
        else if (HEADS[tag] && !IMAGE.test(out)) {
            parent.out += inner ? `\n\n${format ? HEADS[tag] : ''}${inner.replace(/\s*\n\s*/g, ' ')}\n` : '';
        }
        else if (format && inner && (tag === 'c' || tag === 'code')) {
            parent.out += inner.includes('\n') ? `\n\`\`\`\n${inner.replace(/`{3}/g, '\'\'\'')}\n\`\`\`\n` : `\`${inner.replace(/`/g, '\'')}\``;
        }
        else if (format && inner && STRONG[tag] && !IMAGE.test(out)) {
            // Discord wants the marks against the text, on one line, with any space outside them
            const mark = STRONG[tag];
            parent.out += out.replace(/^(\s*)([^\n]*?)(\s*)$/gm, (all, pre, mid, post) => (mid ? `${pre}${mark}${mid}${mark}${post}` : all));
        }
        else {
            parent.out += out;
        }
    },
};
