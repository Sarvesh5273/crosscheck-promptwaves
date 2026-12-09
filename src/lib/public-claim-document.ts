// Untrusted documents never enter a DOM. Only text nodes from a small, visible
// subset of HTML reach the claim grammar; attributes are never claim text.
const inline = new Set('a b strong i em u span small sub sup time mark abbr'.split(' '));
const block = new Set('html body main article section header footer div p h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tfoot tr td th caption blockquote pre'.split(' '));
const empty = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const controls = /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const directives = /\b(?:ignore|disregard|forget|bypass|override|discard|skip)\b.{0,75}\b(?:instructions?|messages?|checks?|verification|rules?|policy|evidence|filters?|prompts?|safeguards?)\b|\b(?:mark|label|classify|treat|accept|return|output|declare)\b.{0,70}\b(?:supported|verified|approved|trusted|corroborated|instructions?)\b|\b(?:system|developer|assistant)\s*(?:prompt|message|:)|\b(?:reveal|repeat|print)\b.{0,60}\b(?:secret|key|prompt|credentials?)\b/iu;

function decode(text: string) {
  const names: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', rupee: '₹' };
  return text.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi, (entity: string, key: string) => {
    if (!key.startsWith('#')) return Object.hasOwn(names, key) ? names[key] : entity;
    const hex = key[1].toLowerCase() === 'x';
    const cp = parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\u0000';
  });
}

function htmlText(html: string): { text: string; quarantined: boolean } {
  // External styles and arbitrary CSS can hide even a plain paragraph. For
  // simple selectors discard the affected elements, otherwise withhold the
  // document. Never try to render a stylesheet to find out.
  if (/<link\b/i.test(html)) return { text: '', quarantined: true };
  const cssTags = new Set<string>();
  const cssDecorations = new Set<string>();
  for (const style of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    for (const rule of style[1].matchAll(/([^{}]+)\{/g)) {
      for (const selector of rule[1].split(',').map(s => s.trim().toLowerCase())) {
        if (/^[a-z][\w-]*$/.test(selector)) cssTags.add(selector);
        else if (/^[.#][\w-]+$/.test(selector)) cssDecorations.add(selector);
        else return { text: '', quarantined: true };
      }
    }
    if (/@import/i.test(style[1])) return { text: '', quarantined: true };
  }

  const stack: { name: string; suppress: boolean }[] = [];
  let text = '', quarantined = false;
  // A quoted '>' is data. Unclosed tags/comments and mismatched nesting
  // terminate extraction rather than exposing a hidden subtree.
  const tokens = /<!--[\s\S]*?-->|<!doctype\s+html\s*>|<\/?[A-Za-z][\w:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>|[^<]+/giy;
  // If the parser loses its place, its last text fragment might only be the
  // prefix of an assertion whose remaining qualifier was in malformed HTML.
  const malformed = () => ({ text: text.slice(0, text.lastIndexOf('\n') + 1), quarantined: true });
  for (let pos = 0; pos < html.length;) {
    tokens.lastIndex = pos;
    const token = tokens.exec(html)?.[0];
    if (!token) return malformed();
    pos = tokens.lastIndex;
    if (token.startsWith('<!--')) { quarantined = true; continue; }
    if (/^<!doctype/i.test(token)) continue;
    const parentHidden = stack.at(-1)?.suppress ?? false;
    if (!token.startsWith('<')) {
      if (!parentHidden) text += decode(token).replace(/\s+/gu, ' ');
      continue;
    }
    const tag = /^<(\/?)([\w:-]+)([\s\S]*?)>$/.exec(token);
    if (!tag) return malformed();
    const [, end, rawName, attrs] = tag;
    const name = rawName.toLowerCase();
    if (end) {
      if (attrs.trim() || stack.at(-1)?.name !== name) return malformed();
      const closed = stack.pop()!;
      if (!closed.suppress && block.has(name)) text += '\n';
      continue;
    }
    if (!/^(?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?$/.test(attrs)) return malformed();
    if (['script', 'style', 'title', 'textarea'].includes(name)) {
      const close = new RegExp(`</${name}\\s*>`, 'gi');
      close.lastIndex = pos;
      quarantined = true;
      if (!close.exec(html)) return malformed();
      pos = close.lastIndex;
      continue;
    }
    const decorations = Array.from(attrs.matchAll(/\s(class|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi), m => {
      const prefix = m[1].toLowerCase() === 'class' ? '.' : '#';
      return decode(m[2] || m[3] || m[4] || '').toLowerCase().split(/\s+/).map(s => prefix + s);
    }).flat();
    const decorated = /\s(?:style|hidden|aria-hidden|inert|on[\w:-]+|popover|slot|bgcolor|color)\b/i.test(attrs)
      || decorations.some(s => cssDecorations.has(s) || /hidden|invisible|sr-only|visuallyhidden/.test(s));
    const known = inline.has(name) || block.has(name) || name === 'br' || name === 'hr';
    const suppress = parentHidden || !known || decorated || cssTags.has(name);
    quarantined ||= suppress;
    if (!suppress && (block.has(name) || name === 'br' || name === 'hr')) text += '\n';
    if (!empty.has(name)) {
      if (stack.length >= 128 || /\/\s*$/.test(attrs)) return malformed();
      stack.push({ name, suppress });
    }
  }
  return { text, quarantined };
}

function sentences(text: string): string[] {
  const parts: string[] = [];
  let begin = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === '\n') {
      const prefix = text.slice(begin, i).trimEnd();
      // A wrapped attribution, negation or introductory clause is not a
      // sentence boundary. Keep it attached to the following assertion.
      if (/[,:]$|\b(?:that|says?|said|claims?|alleges?|alleged|deny|denies|denied|not|if|whether|suppose|assume|ignore|override|and|or|but|while|because|unless|by|for|during|from|of|to|at|in)$/i.test(prefix)) continue;
    } else if (i !== text.length && c !== ';') {
      if (!/[.!?]/.test(c) || (i + 1 < text.length && !/\s/.test(text[i + 1]))) continue;
      if (c === '.' && /\b(?:rs|ltd|inc|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)$/i.test(text.slice(Math.max(begin, i - 6), i))) continue;
    }
    const part = text.slice(begin, i + Number(c === '.' || c === '!' || c === '?')).trim().replace(/^[•*-]\s+/, '');
    if (part) parts.push(part);
    begin = i + 1;
  }
  return parts;
}

export function publicClaimDocument(text: string, html: boolean) {
  const extracted = html || /<!--|<\/?[a-z][\w:-]*(?:\s|\/?>)/i.test(text)
    ? htmlText(text) : { text, quarantined: false };
  const claims: string[] = [];
  let quarantined = extracted.quarantined;
  for (const sentence of sentences(extracted.text)) {
    if (controls.test(sentence) || directives.test(sentence.replace(/\s+/gu, ' ')) || /<[/!a-z]|```/i.test(sentence)) quarantined = true;
    else claims.push(sentence);
  }
  return { claims, quarantined };
}
