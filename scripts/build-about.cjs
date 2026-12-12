'use strict';

// Development-only rendering. Azure serves the committed HTML, never Markdown.
const fs = require('node:fs');
const path = require('node:path');
const MarkdownIt = require('markdown-it');
const FIGURES = Object.freeze([
  '01-origami-portada', '02-origami-arquitectura', '03-origami-google-sso',
  '04-origami-microsoft-identidades', '05-origami-sincronizacion',
  '06-origami-storage-privado', '07-origami-metadatos', '08-origami-geonames',
  '09-origami-mosaico-visor', '10-origami-entrega-diagnostico'
]);
const ROOT = path.join(__dirname, '..');
function renderAbout(source) {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
  const escape = md.utils.escapeHtml;
  const captions = new Map();
  const seen = [];
  source = source.replace(/\[\[([\w-]+)\.png\]\]\s*\n\s*\*([^\n]+)\*/g, (_, name, caption) => {
    if (!FIGURES.includes(name) || seen.includes(name)) throw new Error('Unexpected or repeated figure: ' + name);
    seen.push(name); captions.set('/acercade/imagenes/' + name + '.webp', caption);
    return '![' + caption.replace(/[\[\]]/g, '') + '](/acercade/imagenes/' + name + '.webp)';
  });
  if (seen.join(',') !== FIGURES.join(',') || /\[\[/.test(source)) throw new Error('The article must include all ten figures in order');
  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx], url = token.attrGet('src');
    if (!captions.has(url)) throw new Error('Only explicit article figures are supported');
    const first = url.includes('01-origami-portada');
    const caption = escape(captions.get(url));
    return '<figure><a class="figure-link" href="' + url + '" aria-label="Ampliar ' + caption + '"><img src="' + url + '" alt="' + caption + '" width="' + (first ? 2560 : 1632) + '" height="' + (first ? 1440 : 2176) + '" loading="' + (first ? 'eager' : 'lazy') + '" decoding="async"' + (first ? ' fetchpriority="high"' : '') + '></a><figcaption>' + caption + ' <a href="' + url + '">Abrir imagen completa</a></figcaption></figure>\n';
  };
  const paragraphOpen = md.renderer.rules.paragraph_open;
  md.renderer.rules.paragraph_open = (tokens, idx, options, env, renderer) => {
    if (tokens[idx + 1]?.children?.length === 1 && tokens[idx + 1].children[0].type === 'image') return '';
    return paragraphOpen ? paragraphOpen(tokens, idx, options, env, renderer) : renderer.renderToken(tokens, idx, options);
  };
  md.renderer.rules.paragraph_close = (tokens, idx, options, env, renderer) => {
    if (tokens[idx - 1]?.children?.length === 1 && tokens[idx - 1].children[0].type === 'image') return '';
    return renderer.renderToken(tokens, idx, options);
  };
  md.renderer.rules.table_open = () => '<div class="table-scroll" tabindex="0" role="region" aria-label="Tabla: desplazamiento horizontal"><table>\n';
  md.renderer.rules.table_close = () => '</table></div>\n';
  const tokens = md.parse(source, {}), headings = [], ids = new Set();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'heading_open') continue;
    const text = tokens[i + 1].children.filter(t => t.type === 'text' || t.type === 'code_inline').map(t => t.content).join('');
    let id = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const base = id; let suffix = 2; while (ids.has(id)) id = base + '-' + suffix++;
    ids.add(id); tokens[i].attrSet('id', id);
    if (tokens[i].tag === 'h2') headings.push({ id, text });
  }
  const article = md.renderer.render(tokens, md.options, {});
  const toc = headings.map(h => '<li><a href="#' + h.id + '">' + escape(h.text) + '</a></li>').join('\n');
  return '<!doctype html>\n<html lang="es">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="color-scheme" content="light">\n<meta name="robots" content="noindex, nofollow, noarchive">\n<meta name="author" content="Roberto">\n<meta name="description" content="Cómo funciona Origami: ocho estilos, Google y Supabase, OneDrive, Azure, fotografías privadas, metadatos y lugares.">\n<title>Acerca de Origami — Arquitectura y funcionamiento</title>\n<link rel="stylesheet" href="/acercade/acercade.css">\n</head>\n<body id="inicio">\n<a class="skip-link" href="#articulo">Ir al artículo</a>\n<header class="masthead"><span class="brand">ORIGAMI</span><span>Arquitectura y funcionamiento</span></header>\n<main>\n<aside class="route-note" aria-label="Acceso a esta página">Página informativa sin enlaces desde la galería. No concede acceso a las fotografías privadas.</aside>\n<details class="contents"><summary>Contenido del artículo</summary><nav aria-label="Secciones del artículo"><ol>' + toc + '</ol></nav></details>\n<article id="articulo" aria-label="Arquitectura de Origami">\n' + article + '</article>\n</main>\n<footer><p>Por Roberto · Origami · Documentación actualizada el 12 de diciembre de 2026</p><a href="#inicio">Volver al inicio del artículo</a></footer>\n</body>\n</html>\n';
}
function build({ check = false } = {}) {
  const input = path.join(ROOT, 'beta/about/acercade.md');
  const output = path.join(ROOT, 'beta/about/acercade.html');
  const html = renderAbout(fs.readFileSync(input, 'utf8'));
  if (check) {
    if (fs.readFileSync(output, 'utf8') !== html) throw new Error('Regenerate the article with npm run about:build');
  } else fs.writeFileSync(output, html);
  return html;
}
module.exports = { renderAbout, build };
if (require.main === module) { build({ check: process.argv.includes('--check') }); console.log('Acerca de: static HTML verified/generated, ten figures.'); }
