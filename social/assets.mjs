import fs from 'node:fs';
import path from 'node:path';
import { dPath, mkdir, hash, atomic, readJson, fault } from './io.mjs';
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const layoutVersion = 'reading-cards-v2';
const renderKey = (draft, botName) => hash({ layoutVersion, botName, title: draft.title, body: draft.body, topic: draft.topic, slides: draft.slides });
function pngBytes(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) !== 1080 || bytes.readUInt32BE(20) !== 1440 ||
      !bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) throw fault('STATE_UNREADABLE', '图文卡片文件不完整或尺寸不符');
  return bytes;
}
export async function renderAssets(browser, config, task, draft) {
  // A retry may produce different text after only some pages were rendered.
  // Content-addressed folders keep those partial pages with their original draft.
  const renderFingerprint = renderKey(draft, config.botName);
  const root = mkdir(path.join(config.dataRoot, 'drafts', task.id, renderFingerprint)), assets = [];
  const finalFile = path.join(root, 'final.json'), existing = readJson(finalFile, null);
  if (existing) {
    if (existing.taskId !== task.id || existing.renderFingerprint !== renderFingerprint || renderKey(existing, config.botName) !== renderFingerprint ||
        !Array.isArray(existing.assets) || existing.assets.length !== draft.slides.length ||
        existing.materialFingerprint !== hash(existing.assets.map(a => a.sha256))) throw fault('STATE_UNREADABLE', '不可变稿件与素材标识不符');
    for (const [i, asset] of existing.assets.entries()) {
      const expected = dPath(path.join(root, 'page-' + (i + 1) + '.png'));
      if (asset.file !== expected || !fs.existsSync(expected) || hash(pngBytes(expected)) !== asset.sha256 || fs.statSync(expected).size !== asset.bytes) throw fault('STATE_UNREADABLE', '不可变稿件素材已变化');
    }
    if (existing.assets.reduce((sum, a) => sum + a.bytes, 0) > config.limits.mediaBytesPerPost) throw fault('BUDGET', '素材超过预算');
    return existing;
  }
  for (let i = 0; i < draft.slides.length; i++) {
    const slide = draft.slides[i], hue = parseInt(renderFingerprint.slice(0, 4), 16) % 360;
    const dense = slide.points.length >= 4 || slide.points.reduce((sum, p) => sum + [...(p.label + p.detail)].length, 0) > 190;
    const pointSize = dense ? 26 : slide.points.length === 2 ? 32 : 28;
    const points = slide.points.map(p => '<article><h2>' + escape(p.label) + '</h2><p>' + escape(p.detail) + '</p></article>').join('');
    const html = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>' +
      '*{box-sizing:border-box}body{margin:0;width:1080px;height:1440px;background:hsl(' + hue + ' 24% 96%);color:#243335;font-family:"Microsoft YaHei","Segoe UI",sans-serif;padding:80px 78px;overflow-wrap:anywhere}header{display:flex;align-items:baseline;justify-content:space-between;gap:30px;font-size:24px;line-height:1.5;color:#627374}header span:first-child{max-width:790px}header span:last-child{white-space:nowrap}h1{font-size:' + ([...slide.heading].length > 20 ? 54 : 60) + 'px;line-height:1.3;margin:28px 0 36px;letter-spacing:1px}main{display:grid;gap:' + (dense ? 18 : 24) + 'px}article{background:#ffffffd9;border-left:5px solid hsl(' + hue + ' 24% 50%);border-radius:0 18px 18px 0;padding:' + (dense ? 24 : 32) + 'px 30px}h2{font-size:32px;line-height:1.35;margin:0 0 12px;color:hsl(' + hue + ' 26% 30%)}p{font-size:' + pointSize + 'px;line-height:1.55;margin:0}footer{position:fixed;bottom:66px;left:78px;right:78px;border-top:1px solid #b9c8ca;padding-top:22px;font-size:23px;line-height:1.5;color:#52686d}</style>' +
      '<header><span>' + escape(draft.topic) + '</span><span>' + (i + 1) + ' / ' + draft.slides.length + '</span></header><h1>' + escape(slide.heading) + '</h1><main>' + points + '</main><footer>' + escape(config.botName) + ' · AI 创作<br>资料来源与尚不确定的部分见正文</footer>';
    const file = dPath(path.join(root, 'page-' + (i + 1) + '.png'));
    // Browser.png commits with a temporary file and rename; never reuse a partial image.
    if (!fs.existsSync(file)) await browser.png(html, file);
    const bytes = pngBytes(file);
    assets.push({ file, sha256: hash(bytes), bytes: bytes.length, rights: 'original_programmatic_diagram', mime: 'image/png' });
  }
  if (assets.reduce((sum, a) => sum + a.bytes, 0) > config.limits.mediaBytesPerPost) throw fault('BUDGET', '素材超过预算');
  const saved = { ...draft, taskId: task.id, layoutVersion, renderFingerprint, assets, materialFingerprint: hash(assets.map(a => a.sha256)) };
  atomic(finalFile, saved); return saved;
}
