const tools = require('./tools'); // global.tools, which starts after this does
const { Events, RESTJSONErrorCodes } = require('discord.js');

// Brings the game's Steam page to Discord: its news to the announcements channel, and what people put on its community (reviews,
// discussion topics and replies, guides, screenshots, artwork and videos) to the updates channel. Each source is asked in turn every
// so often and what it has that wasn't there before is posted, oldest first. What was posted is only remembered once Discord has
// taken it, so whatever a failure or a restart holds up is found again on the next check. The first check of a source posts nothing
const API = 'https://api.steampowered.com';
const COMMUNITY = 'https://steamcommunity.com';
const NEWSPAGE = 'https://store.steampowered.com/news/externalpost/steam_community_announcements';
// What Steam's ids are made of: an account number, or a group's, counted from these
const ACCOUNTBASE = 76561197960265728n;
const GROUPBASE = 103582791429521408n;
const FORUM = { forumtype: 'General', gidfeature: '0' };
const FORUMPAGE = 50; // topics asked for at once
const REPLYPAGE = 15; // replies on a page of a topic, for links to one
const THREAD_FORUMTOPIC = 7;
const REVIEWS_UPDATED = 2;
const REVIEWS_ALLPURCHASES = 1;
const FILES_BYDATE = 1;
const PAGE = 100; // the most Steam gives of reviews, replies, files and names at once
const MAXPAGES = 50;
// The kinds of community file, by what QueryFiles calls them
const FILES = {
    artwork: { type: 2, one: 'New artwork', many: 'new artworks' },
    videos: { type: 3, one: 'New video', many: 'new videos' },
    screenshots: { type: 4, one: 'New screenshot', many: 'new screenshots' },
    guides: { type: 10, one: 'New guide', many: 'new guides' },
};
// The languages whose name isn't their code with a capital
const LANGUAGES = { schinese: 'Simplified Chinese', tchinese: 'Traditional Chinese', brazilian: 'Brazilian Portuguese', koreana: 'Korean', latam: 'Latin American Spanish' };
// What Discord allows
const DISCORD_TITLE = 256;
const DISCORD_NAME = 256;
const DISCORD_EMBEDS = 10;
const DISCORD_EMBEDTOTAL = 6000;
const DISCORD_EMBEDSIZE = 4096;
const NEWSPART = DISCORD_EMBEDSIZE - 200; // leaves room for the link after the last part
const TRANSLATEMAX = 1500; // characters of a link to Google Translate
// Characters that show nothing, which some names are made of
const BLANK = /[\s\p{C}\u115F\u1160\u3164\uFFA0\u2800]/gu;
const GROUPLINKS = 15; // files named in a post about several

module.exports = {
    name: 'steam',
    config: null, // config.steam
    bot: null,
    stopped: false,
    timer: null,
    fails: {}, // source -> checks failed in a row
    data: {}, // source -> what of it has been posted, missing until its first check

    start(bot) {
        this.config = bot.config.steam;
        const channels = bot.config.channels || {};
        if (!this.config || !this.config.file || !this.config.key || !(channels.announcements || channels.updates)) {
            global.log.out('Steam: config.steam with its key, and channels.announcements or channels.updates, are needed, not starting.');
            return false;
        }
        this.bot = bot;
        this.channels = channels;
        this.clan = String(BigInt(this.config.group) - GROUPBASE);
        this.data = tools.readjson(this.config.file) || {};
        bot.once(Events.ClientReady, () => this.run());
        return true;
    },
    shutdown() {
        this.stopped = true;
        clearTimeout(this.timer);
    },
    save() {
        return global.tools.writejson(this.config.file, this.data);
    },
    async run() {
        try {
            await this.check();
        }
        catch (err) {
            global.log.error(`Steam: ${err.stack || err}`);
        }
        if (!this.stopped) this.timer = setTimeout(() => this.run(), this.config.interval);
    },

    async check() {
        if (this.channels.announcements) await this.postnews(await this.source('news', () => this.news()));
        if (!this.channels.updates || this.stopped) return;
        const items = [ ...await this.source('reviews', () => this.reviews()) ];
        const found = await this.source('topics', () => this.newtopics());
        items.push(...await this.source('discussions', () => this.discussions(found)));
        for (const kind of Object.keys(FILES)) items.push(...await this.source(kind, () => this.files(kind)));
        await this.postitems(items);
    },
    // Asks one source, whose trouble is its own: the others carry on, and the log channel hears once when it has failed for a
    // while and once when it's back
    async source(name, fun) {
        if (this.stopped) return [];
        try {
            const items = await fun();
            if (this.fails[name] >= this.config.failures) global.log.warn(`Steam: ${name} can be read again.`);
            this.fails[name] = 0;
            return items;
        }
        catch (err) {
            this.fails[name] = (this.fails[name] || 0) + 1;
            const why = err.name === 'TimeoutError' ? 'it took too long to answer' : err.message;
            const text = `Steam: ${name} couldn't be read: ${why}`;
            if (this.fails[name] === this.config.failures) global.log.warn(`${text}. It has failed ${this.fails[name]} times in a row and is still being tried.`);
            else global.log.out(text);
            return [];
        }
    },

    // Steam's answers. An error never has the address in it, which holds the key
    async fetch(url, options = {}) {
        const res = await fetch(url, { ...options, signal: AbortSignal.timeout(this.config.timeout) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        // a restart loads the bot again in the same process, so what's still under way from before it must not save over the new one
        if (this.stopped) throw new Error('the bot is stopping');
        return json;
    },
    async service(method, input, { key = false, post = false } = {}) {
        const params = new URLSearchParams({ input_json: JSON.stringify(input) });
        if (key) params.set('key', this.config.key);
        const url = `${API}/${method}/v1/`;
        const json = await (post ? this.fetch(url, { method: 'POST', body: params }) : this.fetch(`${url}?${params}`));
        if (!json || !json.response) throw new Error('the answer had nothing in it');
        return json.response;
    },
    // Pages through a list, newest first, until a page's last entry is already known; next(cursor) gives { list, cursor }
    async pages(next, known) {
        const all = [], cursors = new Set();
        let cursor = '*';
        for (let i = 0; i < MAXPAGES; i++) {
            cursors.add(cursor);
            const page = await next(cursor);
            all.push(...page.list);
            if (!page.list.length || known(page.list[page.list.length - 1]) || !page.cursor || cursors.has(page.cursor)) return all;
            cursor = page.cursor;
        }
        return all;
    },
    // A source that had something and now has nothing is one that has stopped working, not one that was emptied
    expect(list, seen) {
        if (!list.length && seen && Object.keys(seen).length) throw new Error('nothing was listed, though there was before');
        return list;
    },

    async news() {
        const params = new URLSearchParams({ appid: this.config.appid, count: 20, maxlength: 0, feeds: 'steam_community_announcements' });
        const json = await this.fetch(`${API}/ISteamNews/GetNewsForApp/v2/?${params}`);
        if (!json.appnews || !Array.isArray(json.appnews.newsitems)) throw new Error('the answer had no news in it');
        const list = this.expect(json.appnews.newsitems, this.data.news);
        if (!this.data.news) {
            this.data.news = Object.fromEntries(list.map(o => [ o.gid, o.date || 1 ]));
            this.save();
            return [];
        }
        // when news is taken down, news from before the first check comes into the list in its place
        const first = Math.min(...Object.values(this.data.news)), any = Number.isFinite(first);
        return list.filter(o => !this.data.news[o.gid] && !(any && o.date < first)).sort((a, b) => a.date - b.date);
    },

    async reviews() {
        const seen = this.data.reviews;
        const list = this.expect(await this.pages(async cursor => {
            const res = await this.service('IUserReviewsService/GetAppReviews', { appid: Number(this.config.appid), languages: [ 'all' ],
                filter: REVIEWS_UPDATED, purchase_type: REVIEWS_ALLPURCHASES, filter_offtopic_activity: false, num_per_page: PAGE, cursor });
            return { list: res.reviews || [], cursor: res.cursor };
        }, o => seen && seen[o.recommendationid] && seen[o.recommendationid].time === o.timestamp_updated), seen);
        const entry = o => ({ up: o.voted_up === true, time: o.timestamp_updated });
        if (!seen) {
            this.data.reviews = Object.fromEntries(list.map(o => [ o.recommendationid, entry(o) ]));
            this.save();
            return [];
        }
        const items = [];
        let changed = false;
        for (const o of list) {
            const old = seen[o.recommendationid];
            // Steam's answers can come from a cache older than the last one, whose verdict isn't a change
            if (old && o.timestamp_updated < old.time) continue;
            if (old && old.up === entry(o).up) {
                // an edit that leaves the verdict alone is only noted
                if (old.time !== o.timestamp_updated) {
                    old.time = o.timestamp_updated;
                    changed = true;
                }
                continue;
            }
            items.push({ time: old ? o.timestamp_updated : o.timestamp_created, author: (o.author || {}).steamid, embed: author => this.reviewembed(o, author, !!old),
                mark: () => { seen[o.recommendationid] = entry(o); } });
        }
        if (changed) this.save();
        return items;
    },
    reviewembed(o, author, flipped) {
        const verdict = o.voted_up ? 'Recommended' : 'Not recommended';
        const hours = (o.author.playtime_at_review || o.author.playtime_forever || 0) / 60;
        const language = LANGUAGES[o.language] || `${o.language || ''}`.replace(/^./, c => c.toUpperCase());
        let text = global.bbcode.shorten(global.bbcode.plain(o.review), this.config.textmax);
        if (o.language && o.language !== 'english' && `${o.review}`.trim()) text += `\n\n[Translate](${this.translate(o.review)})`;
        return { author, title: flipped ? `Review changed to: ${verdict}` : `New review: ${verdict}`,
            url: `${COMMUNITY}/profiles/${o.author.steamid}/recommended/${this.config.appid}/`, description: text,
            color: o.voted_up ? this.config.colours.positive : this.config.colours.negative,
            footer: { text: `${hours.toFixed(1)} hours played${language ? ` · ${language}` : ''}` } };
    },
    // Google Translate's page with the text filled in, as much of it as the link has room for
    translate(text) {
        const base = 'https://translate.google.com/?sl=auto&tl=en&op=translate&text=';
        let link = base;
        for (const c of `${text}`.toWellFormed().trim()) {
            const next = encodeURIComponent(c).replace(/[()*_~]/g, s => `%${s.charCodeAt(0).toString(16).toUpperCase()}`);
            if (link.length + next.length > TRANSLATEMAX) break;
            link += next;
        }
        return link;
    },

    // Topics not known yet. No API lists a forum's topics, so their ids, and nothing else, are taken from the list the forum's
    // own page loads; if that ever stops, replies to the topics already known still come
    async newtopics() {
        const seen = this.data.topics, ids = new Set();
        for (let start = 0; start < MAXPAGES * FORUMPAGE; start += FORUMPAGE) {
            const json = await this.fetch(`${COMMUNITY}/forum/${this.clan}/${FORUM.forumtype}/render/${FORUM.gidfeature}/?start=${start}&count=${FORUMPAGE}`);
            const page = [ ...`${json.topics_html || ''}`.matchAll(/data-gidforumtopic="(\d+)"/g) ].map(m => m[1]);
            if (!page.length && start < json.total_count) throw new Error('no topics were found in the list');
            for (const id of page) ids.add(id);
            if (!page.length || start + FORUMPAGE >= json.total_count || (seen && seen[page[page.length - 1]] !== undefined)) break;
        }
        this.expect([ ...ids ], seen);
        return [ ...ids ].filter(id => !seen || seen[id] === undefined);
    },
    async discussions(found) {
        const seen = this.data.topics;
        // the first check needs the list, and waits for one
        if (!seen && !found.length) return [];
        const ids = [ ...new Set([ ...Object.keys(seen || {}), ...found ]) ], topics = [];
        let forum = '';
        for (let i = 0; i < ids.length; i += FORUMPAGE) {
            const res = await this.service('IForumsService/GetTopicDetails', { steamid: this.config.group, ...FORUM, gidtopics: ids.slice(i, i + FORUMPAGE), include_full_text: true });
            topics.push(...(res.topics || []).filter(o => !o.deleted && !o.moved && !o.merged));
            forum = (res.forum_details || {}).gidforum || forum;
        }
        if (ids.length) this.expect(topics, ids);
        if (!seen) {
            this.data.topics = Object.fromEntries(topics.map(o => [ o.gidforumtopic, o.lastpost_date || o.originalpost_date || 0 ]));
            this.save();
            return [];
        }
        const items = [];
        for (const o of topics) {
            const id = o.gidforumtopic, last = seen[id];
            if (last === undefined) {
                items.push({ time: o.originalpost_date, author: this.steamid(o.originalpost_accountid), embed: author => this.topicembed(o, author),
                    mark: () => { seen[id] = o.originalpost_date || 0; } });
            }
            if (!o.replies || o.lastpost_date <= (last === undefined ? 0 : last)) continue;
            for (const { reply, index } of await this.replies(forum, id, last || 0)) {
                items.push({ time: reply.timestamp, author: reply.steamid, embed: author => this.replyembed(o, reply, index, author),
                    mark: () => { seen[id] = Math.max(seen[id] || 0, reply.timestamp); } });
            }
        }
        return items;
    },
    steamid(account) {
        return String(ACCOUNTBASE + BigInt(account || 0));
    },
    // A topic's replies since a time, each with its place in the topic
    async replies(forum, topic, since) {
        const list = [];
        for (let start = 0; start < MAXPAGES * PAGE; start += PAGE) {
            const res = await this.service('ICommunityService/GetCommentThread', { steamid: this.config.group, comment_thread_type: THREAD_FORUMTOPIC,
                gidfeature: forum, gidfeature2: topic, start, count: PAGE }, { post: true });
            const page = res.comments || [];
            page.forEach((reply, i) => {
                if (reply.timestamp > since && !reply.deleted && !reply.hidden) list.push({ reply, index: res.total_count - start - i });
            });
            if (page.length < PAGE || page[page.length - 1].timestamp <= since) break;
        }
        return list;
    },
    topicurl(id) {
        return `${COMMUNITY}/app/${this.config.appid}/discussions/${FORUM.gidfeature}/${id}/`;
    },
    topicembed(o, author) {
        return { author, title: this.title('New topic', o.title), url: this.topicurl(o.gidforumtopic), color: this.config.colours.info,
            description: global.bbcode.shorten(global.bbcode.plain(o.full_text || o.textpreview), this.config.textmax) };
    },
    replyembed(o, reply, index, author) {
        return { author, title: this.title('Reply to', o.title), url: `${this.topicurl(o.gidforumtopic)}?ctp=${Math.max(1, Math.ceil(index / REPLYPAGE))}#c${reply.gidcomment}`,
            color: this.config.colours.info, description: global.bbcode.shorten(global.bbcode.plain(reply.text), this.config.textmax) };
    },
    title(what, name) {
        const text = `${name || ''}`.replace(/\s+/g, ' ').trim();
        return global.bbcode.shorten(text ? `${what}: ${global.bbcode.escape(text)}` : what, DISCORD_TITLE);
    },

    async files(kind) {
        const seen = this.data[kind];
        const list = this.expect(await this.pages(async cursor => {
            const res = await this.service('IPublishedFileService/QueryFiles', { query_type: FILES_BYDATE, cursor, numperpage: PAGE, appid: Number(this.config.appid),
                filetype: FILES[kind].type, return_details: true }, { key: true });
            return { list: (res.publishedfiledetails || []).filter(o => o.result === 1), cursor: res.next_cursor };
        }, o => seen && seen[o.publishedfileid]), seen);
        if (!seen) {
            this.data[kind] = Object.fromEntries(list.map(o => [ o.publishedfileid, o.time_created || 1 ]));
            this.save();
            return [];
        }
        // what one person put up since the last check shares a post
        const groups = new Map();
        for (const o of list.filter(f => !seen[f.publishedfileid]).sort((a, b) => a.time_created - b.time_created)) {
            if (!groups.has(o.creator)) groups.set(o.creator, []);
            groups.get(o.creator).push(o);
        }
        return [ ...groups.values() ].map(group => ({ time: group[0].time_created, author: group[0].creator, embed: author => this.fileembed(kind, group, author),
            mark: () => {
                for (const o of group) seen[o.publishedfileid] = o.time_created || 1;
            } }));
    },
    fileembed(kind, group, author) {
        const url = o => `${COMMUNITY}/sharedfiles/filedetails/?id=${o.publishedfileid}`;
        const mature = o => o.maybe_inappropriate_sex === true || o.maybe_inappropriate_violence === true;
        const note = '*Marked as mature on Steam*';
        const embed = { author, color: this.config.colours.info };
        const shown = group.find(o => !mature(o) && (o.image_url || o.preview_url));
        if (shown) embed.image = { url: kind === 'screenshots' || kind === 'artwork' ? shown.image_url || shown.preview_url : shown.preview_url || shown.image_url };
        if (group.length === 1) {
            const o = group[0];
            const text = global.bbcode.shorten(global.bbcode.plain(o.file_description || o.short_description), this.config.textmax);
            return { ...embed, title: this.title(FILES[kind].one, o.title), url: url(o), description: [ text, mature(o) ? note : '' ].filter(s => s).join('\n\n') };
        }
        const lines = group.slice(0, GROUPLINKS).map((o, i) => {
            const name = global.bbcode.plain(o.title || o.file_description).replace(/\s+/g, ' ');
            return `- [${global.bbcode.shorten(name, 100) || `Number ${i + 1}`}](${url(o)})${mature(o) ? ` ${note}` : ''}`;
        });
        if (group.length > GROUPLINKS) lines.push(`and ${group.length - GROUPLINKS} more`);
        return { ...embed, title: `${group.length} ${FILES[kind].many}`, description: lines.join('\n') };
    },

    // A time as an embed has it, which one without a time goes without
    when(time) {
        return time > 0 ? new Date(time * 1000).toISOString() : undefined;
    },
    // Something Steam sent that can't be made into a post is passed over, so it can't stop everything after it
    build(what, fun) {
        try {
            return fun();
        }
        catch (err) {
            global.log.warn(`Steam: couldn't make a post of ${what}, which was passed over: ${err.stack || err}`);
            return null;
        }
    },

    // News in full, in as many embeds as it takes, split where a section or a list item starts
    newsembeds(o) {
        const parts = [];
        for (const { text, image } of global.bbcode.news(o.contents)) {
            const texts = this.split(text, NEWSPART);
            // an image that starts the news goes with the text after it
            const last = parts[parts.length - 1];
            if (last && !last.text && texts.length) last.text = texts.shift();
            for (const t of texts) parts.push({ text: t });
            if (!image) continue;
            const end = parts[parts.length - 1];
            if (end && !end.image) end.image = image;
            else parts.push({ text: '', image });
        }
        if (!parts.length) parts.push({ text: '' });
        const embeds = parts.map(p => ({ color: this.config.colours.news, ...p.text ? { description: p.text } : {}, ...p.image ? { image: { url: p.image } } : {} }));
        const link = `${NEWSPAGE}/${o.gid}`, end = embeds[embeds.length - 1];
        embeds[0] = { title: this.title('', o.title).replace(/^: /, '') || 'News', url: link, ...embeds[0] };
        end.description = `${end.description ? `${end.description}\n\n` : ''}[Read it on Steam](${link})`;
        end.timestamp = this.when(o.date);
        if (embeds.length === 1) embeds[0] = { ...embeds[0], ...end };
        return embeds;
    },
    split(text, max) {
        const out = [];
        let rest = text.trim();
        while (rest.length > max) {
            const head = rest.slice(0, max + 1);
            // the last heading in the second half, or a line's start, or the end of a sentence, or a space
            const at = [ /\n(?=#{1,3} )/g, /\n(?! )/g, /\n/g, /(?<=[.!?]) /g, / /g ].map(re => [ ...head.matchAll(re) ].map(m => m.index).filter(i => i > max / 2).pop()).find(i => i);
            out.push(rest.slice(0, at || max).trim());
            rest = rest.slice(at || max).trim();
        }
        if (rest) out.push(rest);
        return out;
    },
    // Embeds in as few posts as Discord allows
    pack(embeds) {
        const posts = [];
        let size = 0;
        for (const embed of embeds) {
            const len = global.post.embedsize(embed), last = posts[posts.length - 1];
            if (last && last.length < DISCORD_EMBEDS && size + len <= DISCORD_EMBEDTOTAL) {
                last.push(embed);
                size += len;
            }
            else {
                posts.push([ embed ]);
                size = len;
            }
        }
        return posts;
    },

    // Sends one post, waiting until Discord has it. One that Discord won't take as it is goes without its pictures, and is given up
    // on if that isn't why, so it can't hold up everything after it; anything else that goes wrong is tried again on the next check
    async send(channel, embeds, publish = false) {
        for (const list of [ embeds, embeds.map(e => ({ ...e, image: undefined, author: e.author && { ...e.author, icon_url: undefined } })) ]) {
            const res = await global.post.steam(channel, list, publish);
            if (res.sent) return true;
            if (!res.err || res.err.code !== RESTJSONErrorCodes.InvalidFormBodyOrContentType) return false;
        }
        global.log.warn(`Steam: Discord wouldn't take a post, which was passed over: ${embeds[0].url || embeds[0].title}`);
        return true;
    },
    async postnews(list) {
        for (const o of list) {
            const posts = this.build(`news ${o.gid}`, () => this.pack(this.newsembeds(o))) || [];
            // the posts of it already up, if the last check was cut short
            const part = this.data.part && this.data.part.gid === o.gid ? this.data.part.sent : 0;
            for (let i = part; i < posts.length; i++) {
                if (this.stopped || !await this.send(this.channels.announcements, posts[i], true)) return;
                this.data.part = { gid: o.gid, sent: i + 1 };
                this.save();
            }
            this.data.news[o.gid] = o.date || 1;
            delete this.data.part;
            this.save();
        }
    },
    async postitems(items) {
        if (!items.length || this.stopped) return;
        items.sort((a, b) => (a.time || 0) - (b.time || 0));
        const over = items.length - this.config.catchup;
        if (over > 0) {
            const text = `${over} older ${over === 1 ? 'post' : 'posts'} from Steam ${over === 1 ? 'was' : 'were'} skipped, as there were too many to catch up on. [See them on Steam](${COMMUNITY}/app/${this.config.appid})`;
            if (!await this.send(this.channels.updates, [ { color: this.config.colours.info, description: text } ])) return;
            for (const item of items.splice(0, over)) item.mark();
            this.save();
        }
        const people = await this.people(items.map(item => item.author));
        for (const item of items) {
            const embed = this.build(`something by ${item.author}`, () => ({ ...item.embed(this.author(item.author, people)), timestamp: this.when(item.time) }));
            if (this.stopped || (embed && !await this.send(this.channels.updates, [ embed ]))) return;
            item.mark();
            this.save();
        }
    },
    // The names, avatars and Red Eclipse standing behind Steam ids; a post goes out without them when they can't be had
    async people(ids) {
        const people = new Map(), all = [ ...new Set(ids.filter(id => id)) ];
        try {
            for (let i = 0; i < all.length; i += PAGE) {
                const params = new URLSearchParams({ key: this.config.key, steamids: all.slice(i, i + PAGE).join(',') });
                const json = await this.fetch(`${API}/ISteamUser/GetPlayerSummaries/v2/?${params}`);
                for (const p of json.response.players) people.set(p.steamid, p);
            }
        }
        catch (err) {
            global.log.out(`Steam: names couldn't be read: ${err.message}`);
        }
        // the standing of those who linked Steam to a Red Eclipse account, the first on its own as it may have to sign in to the master
        const standing = async id => {
            const account = global.accounts && global.accounts.master ? await global.accounts.lookupsteam(id) : null;
            if (account) people.set(id, { ...people.get(id), privilege: account.privilege });
        };
        if (all.length) await standing(all[0]);
        await Promise.all(all.slice(1).map(standing));
        return people;
    },
    author(id, people) {
        const p = people.get(id) || {};
        // nobody can wear a standing in their own name, and Discord takes no blank one
        const worn = new RegExp(`[([{<]\\s*(?:${this.config.privileges.join('|')})\\s*[)\\]}>]`, 'gi');
        const own = `${p.personaname || ''}`, plain = own.normalize('NFKC');
        // only a name that wears one is changed, as others are often styled on purpose
        const bare = plain.search(worn) >= 0 ? plain.replace(worn, '') : own;
        const name = bare.replace(BLANK, '') ? bare.trim() : 'A Steam user';
        const standing = this.config.privileges.includes(p.privilege) ? ` (${p.privilege})` : '';
        return { name: `${name.slice(0, DISCORD_NAME - standing.length)}${standing}`, url: `${COMMUNITY}/profiles/${id}/`,
            ...p.avatarmedium ? { icon_url: p.avatarmedium } : {} };
    },
};
