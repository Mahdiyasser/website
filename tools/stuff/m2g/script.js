'use strict';

const FPS = 30;
const REFERENCE_DURATION = 5;
const PREVIEW_SHORT_SIDE = 540;
const APP_TITLE = 'Motion Graphics Generator';
const FONT_FAMILY = '"Segoe UI", Tahoma, Arial, "Noto Sans Arabic", sans-serif';

const settings = {};

let activeTool = null;

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clamp01 = (value) => Math.min(1, Math.max(0, value));

function progress(time, start, end) {
  return clamp01((time - start) / (end - start));
}

function easeOut(t) {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOut(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeFill(t) {
  return 0.15 * t + 0.85 * (0.5 - 0.5 * Math.cos(Math.PI * t));
}

function num(value, fallback) {
  if (value === '' || value == null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function fmtNumber(value, decimals, sep) {
  const text = Math.abs(value).toFixed(decimals);
  const parts = text.split('.');
  const groups = { comma: ',', space: ' ', dot: '.', none: '' };
  const group = groups[sep] === undefined ? ',' : groups[sep];
  const whole = group ? parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, group) : parts[0];
  const decimalChar = sep === 'dot' ? ',' : '.';
  const negative = value < 0 && Number(text) !== 0;
  return (negative ? '-' : '') + whole + (parts[1] ? decimalChar + parts[1] : '');
}

const EASES = {
  fill: easeFill,
  linear: (t) => t,
  smooth: easeInOut,
  out: easeOut,
  in: (t) => t * t * t,
};

const EASE_OPTIONS = [
  ['fill', 'Natural (default)'],
  ['linear', 'Linear (constant speed)'],
  ['smooth', 'Slow start and end'],
  ['out', 'Fast start, slow end'],
  ['in', 'Slow start, fast end'],
];

// One timeline for every tool: intro -> main motion -> outro.
// d is the duration the tool is drawn with (after start delay and fitting).
// The main motion (counting, filling) starts when the intro has finished and
// ends when the outro starts, so it always follows the duration.
function computeTiming(d) {
  const intro = clamp(num(settings.intro, 0.6), 0, d * 0.4);
  const outro = clamp(num(settings.outro, 0.6), 0, d * 0.4);
  const tail = clamp(num(settings.tail, 0.3), 0, d * 0.2);
  const outroStart = d - tail - outro;
  const wait = Math.max(0, num(settings.holdStart, 0));
  const hold = Math.max(0, num(settings.holdEnd, 0));
  const base = settings.motionStart === 'with' ? 0 : intro;
  const mStart = Math.min(base + wait, d * 0.9);
  const mEnd = Math.max(mStart + 0.05, outroStart - hold);
  return { d, intro, outro, tail, outroStart, mStart, mEnd, frame: 1 / FPS };
}

let timing = computeTiming(REFERENCE_DURATION);
let probing = false;

function stagger() {
  return Math.max(0, num(settings.stagger, 1));
}

// 0 -> 1 over the main motion window, with the chosen easing.
function motionProgress(time, duration) {
  const range = computeTiming(duration);
  const ease = EASES[settings.motionEase] || EASES.fill;
  return ease(progress(time, range.mStart, range.mEnd));
}

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const red = n >> 16;
  const green = (n >> 8) & 255;
  const blue = n & 255;
  return (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

function getVideoSize(shortSide) {
  const [ratioW, ratioH] = settings.ratio.split(':').map(Number);
  let width, height;

  if (ratioW >= ratioH) {
    height = shortSide;
    width = shortSide * ratioW / ratioH;
  } else {
    width = shortSide;
    height = shortSide * ratioH / ratioW;
  }

  return [Math.round(width / 2) * 2, Math.round(height / 2) * 2];
}

const dom = {
  sidebar: $('sidebar'),
  nav: $('nav'),
  search: $('search'),
  menuToggle: $('menu-toggle'),

  home: $('home'),
  cards: $('cards'),
  heroForm: $('hero-form'),
  heroInput: $('hero-input'),
  heroChips: $('hero-chips'),
  heroResult: $('hero-result'),
  studio: $('studio'),
  toolIcon: $('tool-icon'),
  toolName: $('tool-name'),
  toolDesc: $('tool-desc'),

  canvas: $('preview'),
  play: $('play'),
  scrub: $('scrub'),
  time: $('time'),

  fields: $('fields'),
  color: $('color'),
  bg: $('bg'),
  ratio: $('ratio'),
  duration: $('duration'),
  quality: $('quality'),

  imageUrl: $('image-url'),
  imageFile: $('image-file'),
  imageUpload: $('image-upload'),
  imageClear: $('image-clear'),
  imageNote: $('image-note'),
  imageField: $('image-field'),

  exportButton: $('export'),
  progressBar: $('progress-bar'),
  status: $('status'),
};

const imageState = { img: null, token: 0 };

function setImageNote(message, isError) {
  dom.imageNote.textContent = message || '';
  dom.imageNote.classList.toggle('error', Boolean(isError));
}

function loadImage(src) {
  const token = ++imageState.token;
  imageState.img = null;

  if (!src) {
    setImageNote('');
    return;
  }

  setImageNote('Loading image...');
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (token !== imageState.token) return;
    imageState.img = img;
    setImageNote('Image ready.');
  };
  img.onerror = () => {
    if (token !== imageState.token) return;
    setImageNote("Couldn't load this image. The website may block it, so try uploading the file instead.", true);
  };
  img.src = src;
}

function drawImageCircle(ctx, img, cx, cy, diameter) {
  const scale = Math.max(diameter / img.naturalWidth, diameter / img.naturalHeight);
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, diameter / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
  ctx.restore();
}

function drawAvatar(ctx, name, cx, cy, diameter) {
  if (imageState.img) {
    drawImageCircle(ctx, imageState.img, cx, cy, diameter);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, diameter / 2, 0, Math.PI * 2);
    ctx.strokeStyle = settings.color;
    ctx.lineWidth = Math.max(1.5, diameter * 0.05);
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.arc(cx, cy, diameter / 2, 0, Math.PI * 2);
  ctx.fillStyle = settings.color;
  ctx.fill();

  ctx.fillStyle = contrastColor(settings.color);
  ctx.font = '700 ' + diameter * 0.38 + 'px ' + FONT_FAMILY;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(getInitials(name), cx, cy + diameter * 0.02);
}

function strokePath(ctx, length, amount, tracePath) {
  ctx.save();
  if (amount < 1) {
    ctx.setLineDash([length * amount, length * 2]);
  }
  ctx.beginPath();
  tracePath();
  ctx.stroke();
  ctx.restore();
}

function traceCounterClockwise(ctx, x, y, width, height) {
  ctx.moveTo(x, y);
  ctx.lineTo(x, y + height);
  ctx.lineTo(x + width, y + height);
  ctx.lineTo(x + width, y);
  ctx.closePath();
}

function drawOutlineFull(ctx, width, height, unit, amount) {
  const margin = unit * 0.04;
  const rectW = width - 2 * margin;
  const rectH = height - 2 * margin;

  strokePath(ctx, 2 * (rectW + rectH), amount, () => {
    ctx.rect(margin, margin, rectW, rectH);
  });
}

function drawOutlineBottom(ctx, width, height, unit, amount) {
  const margin = unit * 0.06;
  const y = height - unit * 0.1;
  const thickness = ctx.lineWidth;

  ctx.fillRect(margin, y - thickness / 2, (width - 2 * margin) * amount, thickness);
}

function drawOutlineSplit(ctx, width, height, unit, amount) {
  const margin = unit * 0.04;
  const left = margin;
  const right = width - margin;
  const top = margin;
  const bottom = height - margin;
  const centerX = width / 2;
  const halfLength = (right - left) + (bottom - top);

  ctx.lineJoin = 'miter';

  strokePath(ctx, halfLength, amount, () => {
    ctx.moveTo(centerX, top);
    ctx.lineTo(right, top);
    ctx.lineTo(right, bottom);
    ctx.lineTo(centerX, bottom);
  });

  strokePath(ctx, halfLength, amount, () => {
    ctx.moveTo(centerX, top);
    ctx.lineTo(left, top);
    ctx.lineTo(left, bottom);
    ctx.lineTo(centerX, bottom);
  });
}

function drawOutlineDouble(ctx, width, height, unit, amount) {
  const outerMargin = unit * 0.035;
  const innerMargin = unit * 0.07;
  const outerW = width - 2 * outerMargin;
  const outerH = height - 2 * outerMargin;
  const innerW = width - 2 * innerMargin;
  const innerH = height - 2 * innerMargin;

  strokePath(ctx, 2 * (outerW + outerH), amount, () => {
    ctx.rect(outerMargin, outerMargin, outerW, outerH);
  });

  strokePath(ctx, 2 * (innerW + innerH), amount, () => {
    traceCounterClockwise(ctx, innerMargin, innerMargin, innerW, innerH);
  });
}

function drawOutlineBars(ctx, width, height, unit, amount) {
  const margin = unit * 0.06;
  const topY = unit * 0.1;
  const bottomY = height - unit * 0.1;
  const thickness = ctx.lineWidth;
  const length = (width - 2 * margin) * amount;

  ctx.fillRect(margin, topY - thickness / 2, length, thickness);
  ctx.fillRect(width - margin - length, bottomY - thickness / 2, length, thickness);
}

const OUTLINE_STYLES = {
  full: { label: 'Whole screen', draw: drawOutlineFull },
  bottom: { label: 'Bottom line', draw: drawOutlineBottom },
  split: { label: 'Split border', draw: drawOutlineSplit },
  double: { label: 'Double frame', draw: drawOutlineDouble },
  bars: { label: 'Top and bottom lines', draw: drawOutlineBars },
};

const outlineStyleOptions = Object.entries(OUTLINE_STYLES).map(([id, style]) => [id, style.label]);

function drawOutline(ctx, width, height, time, duration) {
  const unit = Math.min(width, height);
  const wait = Math.min(Math.max(0, num(settings.holdStart, 0)), duration * 0.9);
  const hold = Math.max(0, num(settings.holdEnd, 0));
  const end = Math.max(wait + 0.05, duration - timing.frame - hold);
  const ease = EASES[settings.motionEase] || EASES.linear;
  const amount = ease(progress(time, wait, end));
  if (amount <= 0) return;

  ctx.strokeStyle = settings.color;
  ctx.fillStyle = settings.color;
  ctx.lineWidth = Math.max(0.01, num(settings.thickness, 4)) * unit / 300;
  ctx.lineCap = settings.cap || 'butt';

  const style = OUTLINE_STYLES[settings.style] || OUTLINE_STYLES.full;
  style.draw(ctx, width, height, unit, amount);
}

function contrastColor(hex) {
  return luminance(hex) > 0.55 ? '#111' : '#fff';
}

function fitText(ctx, text, size, weight, maxWidth) {
  ctx.font = weight + ' ' + size + 'px ' + FONT_FAMILY;
  let width = ctx.measureText(text).width;

  if (width > maxWidth) {
    size *= maxWidth / width;
    width = maxWidth;
  }
  return { size, width };
}

function animationIn(time, delay) {
  const start = (delay || 0) * stagger();
  return easeOut(progress(time, start, start + Math.max(timing.intro, 0.001)));
}

function animationOut(time, duration, delay) {
  const start = duration - timing.tail - timing.outro + (delay || 0) * stagger();
  return easeInOut(progress(time, start, start + Math.max(timing.outro, 0.001)));
}

function drawWithAlpha(ctx, alpha, drawContent) {
  if (alpha <= 0.001) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  drawContent();
  ctx.restore();
}

function drawWithWipe(ctx, x, y, width, height, reveal, remove, drawContent) {
  const visibleLeft = x + width * remove;
  const visibleRight = x + width * reveal;
  if (visibleRight - visibleLeft < 0.5) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(visibleLeft, y, visibleRight - visibleLeft, height);
  ctx.clip();
  drawContent();
  ctx.restore();
}

function roundedRectPath(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

function getInitials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => [...word][0]).join('').toUpperCase();
}

function setLetterSpacing(ctx, pixels, text) {
  if (!('letterSpacing' in ctx)) return;
  ctx.letterSpacing = /[\u0600-\u06FF]/.test(text) ? '0px' : pixels + 'px';
}

function drawPersonClassic(ctx, width, height, time, duration, layout) {
  const { name, profession, left, bottom } = layout;

  const maxTextWidth = width - 2 * left - layout.baseSize * 2;
  const nameFit = fitText(ctx, name, layout.baseSize, 700, maxTextWidth);
  const professionFit = fitText(ctx, profession, nameFit.size * 0.55, 500, maxTextWidth);
  const nameSize = nameFit.size;
  const professionSize = professionFit.size;

  const padding = nameSize * 0.5;
  const accentBarWidth = nameSize * 0.16;
  const nameBoxHeight = nameSize * 1.65;
  const professionBoxHeight = profession ? professionSize * 1.9 : 0;
  const totalHeight = nameBoxHeight + professionBoxHeight;
  const top = bottom - totalHeight;
  const boxLeft = left + accentBarWidth;

  ctx.textBaseline = 'middle';

  const barGrow = easeOut(progress(time, 0, 0.5));
  const barShrink = easeInOut(progress(time, duration - 0.6, duration));
  const barTop = top + totalHeight * (1 - barGrow);
  const barBottom = top + totalHeight * (1 - barShrink);
  if (barBottom - barTop > 0.5) {
    ctx.fillStyle = settings.color;
    ctx.fillRect(left, barTop, accentBarWidth, barBottom - barTop);
  }

  const nameIn = animationIn(time, 0.15);
  const nameBoxWidth = nameFit.width + 2 * padding;
  drawWithWipe(ctx, boxLeft, top, nameBoxWidth, nameBoxHeight, nameIn, animationOut(time, duration, 0.15), () => {
    ctx.fillStyle = settings.color;
    ctx.fillRect(boxLeft, top, nameBoxWidth, nameBoxHeight);

    ctx.fillStyle = contrastColor(settings.color);
    ctx.font = '700 ' + nameSize + 'px ' + FONT_FAMILY;
    ctx.fillText(name, boxLeft + padding - (1 - nameIn) * nameSize * 0.5, top + nameBoxHeight / 2 + nameSize * 0.03);
  });

  if (profession) {
    const professionIn = animationIn(time, 0.3);
    const professionTop = top + nameBoxHeight;
    const professionBoxWidth = professionFit.width + 2 * padding;
    const isLightBackground = luminance(settings.bg) > 0.5;

    drawWithWipe(ctx, boxLeft, professionTop, professionBoxWidth, professionBoxHeight, professionIn, animationOut(time, duration, 0.3), () => {
      ctx.fillStyle = isLightBackground ? '#111' : '#fff';
      ctx.fillRect(boxLeft, professionTop, professionBoxWidth, professionBoxHeight);

      ctx.fillStyle = isLightBackground ? '#fff' : '#111';
      ctx.font = '500 ' + professionSize + 'px ' + FONT_FAMILY;
      ctx.fillText(profession, boxLeft + padding - (1 - professionIn) * professionSize * 0.5, professionTop + professionBoxHeight / 2 + professionSize * 0.03);
    });
  }
}

function drawPersonMinimal(ctx, width, height, time, duration, layout) {
  const { name, profession, left, bottom } = layout;
  const textColor = contrastColor(settings.bg);
  const maxTextWidth = width - 2 * left;

  const nameFit = fitText(ctx, name, layout.baseSize * 1.1, 700, maxTextWidth);
  const professionFit = fitText(ctx, profession, layout.baseSize * 0.55, 400, maxTextWidth);

  const lineThickness = Math.max(2, nameFit.size * 0.07);
  const gap = nameFit.size * 0.18;
  const nameHeight = nameFit.size * 1.2;
  const professionHeight = profession ? professionFit.size * 1.5 : 0;
  const lineLength = Math.max(nameFit.width, professionFit.width);

  const top = bottom - (nameHeight + gap * 2 + lineThickness + professionHeight);
  const lineY = top + nameHeight + gap;

  ctx.textBaseline = 'middle';

  const lineGrow = easeOut(progress(time, 0, 0.7));
  const lineShrink = easeInOut(progress(time, duration - 0.7, duration));
  const lineStart = left + lineLength * lineShrink;
  const lineEnd = left + lineLength * lineGrow;
  if (lineEnd - lineStart > 0.5) {
    ctx.fillStyle = settings.color;
    ctx.fillRect(lineStart, lineY, lineEnd - lineStart, lineThickness);
  }

  const nameIn = animationIn(time, 0.15);
  const nameAlpha = nameIn * (1 - animationOut(time, duration, 0.15));
  drawWithAlpha(ctx, nameAlpha, () => {
    ctx.fillStyle = textColor;
    ctx.font = '700 ' + nameFit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(name, left, top + nameHeight / 2 + (1 - nameIn) * nameFit.size * 0.4);
  });

  if (profession) {
    const professionIn = animationIn(time, 0.3);
    const professionAlpha = professionIn * (1 - animationOut(time, duration, 0.3)) * 0.75;
    const professionY = lineY + lineThickness + gap + professionHeight / 2;
    drawWithAlpha(ctx, professionAlpha, () => {
      ctx.fillStyle = textColor;
      ctx.font = '400 ' + professionFit.size + 'px ' + FONT_FAMILY;
      ctx.fillText(profession, left, professionY + (1 - professionIn) * professionFit.size * 0.4);
    });
  }
}

function drawPersonCard(ctx, width, height, time, duration, layout) {
  const { name, profession, left, bottom } = layout;
  const isLightBackground = luminance(settings.bg) > 0.5;
  const textColor = contrastColor(settings.bg);

  const baseNameSize = layout.baseSize * 0.85;
  const padding = baseNameSize * 0.55;
  const avatarSize = baseNameSize * (profession ? 2 : 1.6);
  const textOffset = padding + avatarSize + padding * 0.8;
  const maxTextWidth = width - 2 * left - textOffset - padding * 1.2;

  const nameFit = fitText(ctx, name, baseNameSize, 700, maxTextWidth);
  const professionFit = fitText(ctx, profession, nameFit.size * 0.62, 400, maxTextWidth);

  const cardWidth = textOffset + Math.max(nameFit.width, professionFit.width) + padding * 1.2;
  const cardHeight = avatarSize + padding * 2;
  const top = bottom - cardHeight;
  const centerY = top + cardHeight / 2;

  const amountIn = animationIn(time, 0);
  const amountOut = animationOut(time, duration, 0);
  const offsetY = (1 - amountIn) * cardHeight * 0.6 + amountOut * cardHeight * 0.3;

  drawWithAlpha(ctx, amountIn * (1 - amountOut), () => {
    ctx.translate(0, offsetY);

    roundedRectPath(ctx, left, top, cardWidth, cardHeight, cardHeight * 0.3);
    ctx.fillStyle = isLightBackground ? '#ffffff' : 'rgba(255, 255, 255, 0.12)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.25)';
    ctx.shadowBlur = baseNameSize * 0.8;
    ctx.shadowOffsetY = baseNameSize * 0.2;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    if (!isLightBackground) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = Math.max(1, baseNameSize * 0.03);
      ctx.stroke();
    }

    const avatarX = left + padding + avatarSize / 2;
    drawAvatar(ctx, name, avatarX, centerY, avatarSize);

    const textX = left + textOffset;
    ctx.textAlign = 'left';
    ctx.fillStyle = textColor;
    ctx.font = '700 ' + nameFit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(name, textX, profession ? centerY - nameFit.size * 0.38 : centerY);

    if (profession) {
      ctx.globalAlpha *= 0.7;
      ctx.font = '400 ' + professionFit.size + 'px ' + FONT_FAMILY;
      ctx.fillText(profession, textX, centerY + nameFit.size * 0.5);
    }
  });
}

function drawPersonCenter(ctx, width, height, time, duration, layout) {
  const { name, profession, isLandscape } = layout;
  const textColor = contrastColor(settings.bg);
  const centerX = width / 2;
  const centerY = height * (isLandscape ? 0.78 : 0.74);
  const maxTextWidth = width * 0.86;

  const nameFit = fitText(ctx, name, layout.baseSize * 1.25, 700, maxTextWidth);

  const professionText = profession.toUpperCase();
  setLetterSpacing(ctx, nameFit.size * 0.1, professionText);
  const professionFit = fitText(ctx, professionText, nameFit.size * 0.4, 500, maxTextWidth);

  const gap = nameFit.size * 0.2;
  const lineThickness = Math.max(2, nameFit.size * 0.05);
  const nameHeight = nameFit.size * 1.2;
  const professionHeight = profession ? professionFit.size * 1.6 : 0;
  const blockHeight = nameHeight + gap * 2 + lineThickness + professionHeight;

  const top = centerY - blockHeight / 2;
  const nameY = top + nameHeight / 2;
  const lineY = top + nameHeight + gap;
  const professionY = lineY + lineThickness + gap + professionHeight / 2;
  const lineLength = Math.max(nameFit.width, professionFit.width);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const nameIn = animationIn(time, 0.15);
  drawWithAlpha(ctx, nameIn * (1 - animationOut(time, duration, 0.15)), () => {
    const scale = 0.9 + 0.1 * nameIn;
    ctx.translate(centerX, nameY);
    ctx.scale(scale, scale);
    ctx.fillStyle = textColor;
    ctx.font = '700 ' + nameFit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(name, 0, 0);
  });

  const lineAmount = easeOut(progress(time, 0, 0.7)) * (1 - easeInOut(progress(time, duration - 0.7, duration)));
  if (lineAmount > 0.001) {
    ctx.fillStyle = settings.color;
    ctx.fillRect(centerX - lineLength * lineAmount / 2, lineY, lineLength * lineAmount, lineThickness);
  }

  if (profession) {
    const professionIn = animationIn(time, 0.35);
    drawWithAlpha(ctx, professionIn * (1 - animationOut(time, duration, 0.35)), () => {
      setLetterSpacing(ctx, nameFit.size * 0.1, professionText);
      ctx.fillStyle = settings.color;
      ctx.font = '500 ' + professionFit.size + 'px ' + FONT_FAMILY;
      ctx.fillText(professionText, centerX, professionY + (1 - professionIn) * professionFit.size * 0.5);
    });
  }
}

function drawPersonBanner(ctx, width, height, time, duration, layout) {
  const { name, profession, isLandscape } = layout;
  const left = width * 0.06;
  const bandBottom = height * (isLandscape ? 0.92 : 0.84);
  const maxTextWidth = width - 2 * left;
  const textColor = contrastColor(settings.color);

  const nameFit = fitText(ctx, name, layout.baseSize, 700, maxTextWidth);
  const professionFit = fitText(ctx, profession, nameFit.size * 0.52, 500, maxTextWidth);

  const paddingY = nameFit.size * 0.5;
  const nameHeight = nameFit.size * 1.2;
  const professionHeight = profession ? professionFit.size * 1.4 : 0;
  const bandHeight = paddingY * 2 + nameHeight + professionHeight;
  const bandTop = bandBottom - bandHeight;

  const hiddenDistance = height - bandTop;
  const offsetY = (1 - animationIn(time, 0) + animationOut(time, duration, 0)) * hiddenDistance;

  ctx.save();
  ctx.translate(0, offsetY);

  ctx.fillStyle = settings.color;
  ctx.fillRect(0, bandTop, width, bandHeight);

  ctx.globalAlpha = 0.35;
  ctx.fillStyle = textColor;
  ctx.fillRect(0, bandTop, width, Math.max(2, nameFit.size * 0.06));
  ctx.globalAlpha = 1;

  ctx.textBaseline = 'middle';
  ctx.fillStyle = textColor;

  const nameIn = animationIn(time, 0.25);
  drawWithAlpha(ctx, nameIn, () => {
    ctx.font = '700 ' + nameFit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(name, left - (1 - nameIn) * nameFit.size, bandTop + paddingY + nameHeight / 2);
  });

  if (profession) {
    const professionIn = animationIn(time, 0.4);
    drawWithAlpha(ctx, professionIn * 0.85, () => {
      ctx.font = '500 ' + professionFit.size + 'px ' + FONT_FAMILY;
      ctx.fillText(profession, left - (1 - professionIn) * professionFit.size, bandTop + paddingY + nameHeight + professionHeight / 2);
    });
  }

  ctx.restore();
}

const PERSON_STYLES = {
  classic: { label: 'Classic bars', draw: drawPersonClassic },
  minimal: { label: 'Minimal underline', draw: drawPersonMinimal },
  card: { label: 'Card with initials', draw: drawPersonCard },
  center: { label: 'Cinematic center', draw: drawPersonCenter },
  banner: { label: 'Full-width banner', draw: drawPersonBanner },
};

const personStyleOptions = Object.entries(PERSON_STYLES).map(([id, style]) => [id, style.label]);

function drawPerson(ctx, width, height, time, duration) {
  const isLandscape = width >= height;
  const unit = Math.min(width, height);

  const layout = {
    name: (settings.name || '').trim() || ' ',
    profession: (settings.profession || '').trim(),
    isLandscape,
    unit,
    left: width * 0.07,
    bottom: height * (isLandscape ? 0.88 : 0.8),
    baseSize: unit * (isLandscape ? 0.06 : 0.065),
  };

  const style = PERSON_STYLES[settings.style] || PERSON_STYLES.classic;

  ctx.save();
  ctx.direction = containsArabic(layout.name + layout.profession) ? 'rtl' : 'ltr';
  ctx.textAlign = 'left';
  style.draw(ctx, width, height, time, duration, layout);
  ctx.restore();
}

function easeOutBack(t) {
  const overshoot = 1.70158;
  return 1 + (overshoot + 1) * Math.pow(t - 1, 3) + overshoot * Math.pow(t - 1, 2);
}

function getCountdownState(time, duration) {
  const from = Math.round(num(settings.from, 5));
  const end = Math.min(from, Math.round(num(settings.endAt, 1)));
  const steps = from - end + 1;
  const wait = Math.min(Math.max(0, num(settings.holdStart, 0)), duration * 0.8);
  const hold = Math.max(0, num(settings.holdEnd, 0));
  const stop = Math.max(wait + 0.05, duration - hold);
  const span = stop - wait;
  const local = clamp(time - wait, 0, span - 0.0001);
  const stepDuration = span / steps;
  const index = Math.min(steps - 1, Math.floor(local / stepDuration));

  return {
    time,
    from,
    index,
    number: from - index,
    stepProgress: clamp01((local - index * stepDuration) / stepDuration),
    totalProgress: clamp01(local / span),
  };
}

function drawCountdownLabel(ctx, width, y, unit, color, alpha) {
  const label = (settings.label || '').trim();
  if (!label) return;

  const fit = fitText(ctx, label, unit * 0.045, 500, width * 0.8);
  drawWithAlpha(ctx, alpha, () => {
    ctx.fillStyle = color;
    ctx.font = '500 ' + fit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(label, width / 2, y);
  });
}

function drawCountdownFilm(ctx, width, height, unit, state) {
  const centerX = width / 2;
  const centerY = height / 2;
  const radius = unit * 0.34;
  const textColor = contrastColor(settings.bg);
  const sweepAngle = state.stepProgress * Math.PI * 2;
  const startAngle = -Math.PI / 2;

  ctx.strokeStyle = textColor;
  ctx.lineWidth = Math.max(1, unit * 0.003);
  ctx.globalAlpha = 0.35;
  ctx.beginPath();
  ctx.moveTo(0, centerY);
  ctx.lineTo(width, centerY);
  ctx.moveTo(centerX, 0);
  ctx.lineTo(centerX, height);
  ctx.stroke();

  ctx.globalAlpha = 0.22;
  ctx.fillStyle = settings.color;
  ctx.beginPath();
  ctx.moveTo(centerX, centerY);
  ctx.arc(centerX, centerY, radius, startAngle, startAngle + sweepAngle);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.strokeStyle = settings.color;
  ctx.lineWidth = unit * 0.012;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = unit * 0.005;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius * 0.82, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = unit * 0.006;
  ctx.beginPath();
  ctx.moveTo(centerX, centerY);
  ctx.lineTo(centerX + Math.cos(startAngle + sweepAngle) * radius, centerY + Math.sin(startAngle + sweepAngle) * radius);
  ctx.stroke();

  const flash = Math.max(0, 1 - state.stepProgress * 10);
  drawWithAlpha(ctx, flash * 0.12, () => {
    ctx.fillStyle = textColor;
    ctx.fillRect(0, 0, width, height);
  });

  ctx.fillStyle = textColor;
  ctx.font = '800 ' + radius * 1.3 + 'px ' + FONT_FAMILY;
  ctx.fillText(String(state.number), centerX, centerY + radius * 0.06);

  drawCountdownLabel(ctx, width, centerY + radius + unit * 0.07, unit, textColor, 0.7);
}

const SEVEN_SEGMENT_DIGITS = {
  0: 'abcdef',
  1: 'bc',
  2: 'abdeg',
  3: 'abcdg',
  4: 'bcfg',
  5: 'acdfg',
  6: 'acdefg',
  7: 'abc',
  8: 'abcdefg',
  9: 'abcdfg',
};

function traceHorizontalSegment(ctx, x0, x1, y, thickness) {
  const half = thickness / 2;
  ctx.moveTo(x0, y);
  ctx.lineTo(x0 + half, y - half);
  ctx.lineTo(x1 - half, y - half);
  ctx.lineTo(x1, y);
  ctx.lineTo(x1 - half, y + half);
  ctx.lineTo(x0 + half, y + half);
  ctx.closePath();
}

function traceVerticalSegment(ctx, x, y0, y1, thickness) {
  const half = thickness / 2;
  ctx.moveTo(x, y0);
  ctx.lineTo(x + half, y0 + half);
  ctx.lineTo(x + half, y1 - half);
  ctx.lineTo(x, y1);
  ctx.lineTo(x - half, y1 - half);
  ctx.lineTo(x - half, y0 + half);
  ctx.closePath();
}

function drawSevenSegmentDigit(ctx, digit, x, y, width, height, thickness, glow) {
  const left = x + thickness / 2;
  const right = x + width - thickness / 2;
  const top = y + thickness / 2;
  const middle = y + height / 2;
  const bottom = y + height - thickness / 2;
  const inset = thickness * 0.6;

  const segments = {
    a: () => traceHorizontalSegment(ctx, left + inset, right - inset, top, thickness),
    b: () => traceVerticalSegment(ctx, right, top + inset, middle - inset, thickness),
    c: () => traceVerticalSegment(ctx, right, middle + inset, bottom - inset, thickness),
    d: () => traceHorizontalSegment(ctx, left + inset, right - inset, bottom, thickness),
    e: () => traceVerticalSegment(ctx, left, middle + inset, bottom - inset, thickness),
    f: () => traceVerticalSegment(ctx, left, top + inset, middle - inset, thickness),
    g: () => traceHorizontalSegment(ctx, left + inset, right - inset, middle, thickness),
  };

  const litSegments = SEVEN_SEGMENT_DIGITS[digit] || '';

  Object.keys(segments).forEach((name) => {
    const isLit = litSegments.includes(name);
    ctx.save();
    ctx.globalAlpha = isLit ? 1 : 0.1;
    ctx.shadowColor = isLit ? settings.color : 'transparent';
    ctx.shadowBlur = isLit ? glow : 0;
    ctx.fillStyle = settings.color;
    ctx.beginPath();
    segments[name]();
    ctx.fill();
    ctx.restore();
  });
}

function drawCountdownDigital(ctx, width, height, unit, state) {
  const text = String(state.number);
  const isLight = luminance(settings.bg) > 0.5;
  const digitHeight = unit * 0.42;
  const digitWidth = digitHeight * 0.55;
  const thickness = digitWidth * 0.17;
  const gap = digitWidth * 0.3;
  const padding = digitHeight * 0.18;
  const totalWidth = text.length * digitWidth + (text.length - 1) * gap;
  const startX = width / 2 - totalWidth / 2;
  const topY = height / 2 - digitHeight / 2;

  roundedRectPath(ctx, startX - padding, topY - padding, totalWidth + padding * 2, digitHeight + padding * 2, padding * 0.6);
  ctx.fillStyle = isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.35)';
  ctx.fill();
  ctx.strokeStyle = settings.color;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = Math.max(1, unit * 0.004);
  ctx.stroke();
  ctx.globalAlpha = 1;

  const glow = thickness * (1.2 + (1 - state.stepProgress) * 1.5);
  for (let i = 0; i < text.length; i++) {
    drawSevenSegmentDigit(ctx, text[i], startX + i * (digitWidth + gap), topY, digitWidth, digitHeight, thickness, glow);
  }

  drawCountdownLabel(ctx, width, topY + digitHeight + padding + unit * 0.08, unit, contrastColor(settings.bg), 0.7);
}

function drawCountdownRing(ctx, width, height, unit, state) {
  const centerX = width / 2;
  const centerY = height / 2;
  const radius = unit * 0.3;
  const thickness = unit * 0.022;
  const textColor = contrastColor(settings.bg);
  const startAngle = -Math.PI / 2;
  const remaining = 1 - state.stepProgress;

  ctx.lineCap = 'round';
  ctx.lineWidth = thickness;

  ctx.strokeStyle = textColor;
  ctx.globalAlpha = 0.12;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  if (remaining > 0.002) {
    ctx.strokeStyle = settings.color;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, startAngle, startAngle + Math.PI * 2 * remaining);
    ctx.stroke();
  }

  const pop = easeOut(progress(state.stepProgress, 0, 0.25));
  const scale = 1.15 - 0.15 * pop;
  drawWithAlpha(ctx, 0.2 + 0.8 * pop, () => {
    ctx.translate(centerX, centerY);
    ctx.scale(scale, scale);
    ctx.fillStyle = textColor;
    ctx.font = '700 ' + radius * 1.1 + 'px ' + FONT_FAMILY;
    ctx.fillText(String(state.number), 0, radius * 0.04);
  });

  drawCountdownLabel(ctx, width, centerY + radius + thickness + unit * 0.06, unit, textColor, 0.7);
}

function drawCountdownSlide(ctx, width, height, unit, state) {
  const centerX = width / 2;
  const centerY = height * 0.46;
  const size = unit * 0.5;
  const textColor = contrastColor(settings.bg);
  const move = easeOut(progress(state.stepProgress, 0, 0.3));

  ctx.fillStyle = textColor;
  ctx.font = '800 ' + size + 'px ' + FONT_FAMILY;

  drawWithAlpha(ctx, move, () => {
    ctx.fillText(String(state.number), centerX, centerY + (1 - move) * size * 0.5);
  });

  if (state.index > 0) {
    drawWithAlpha(ctx, 1 - move, () => {
      ctx.fillText(String(state.number + 1), centerX, centerY - move * size * 0.5);
    });
  }

  const barWidth = Math.min(width * 0.5, unit * 0.8);
  const barHeight = Math.max(3, unit * 0.012);
  const barX = centerX - barWidth / 2;
  const barY = height * 0.78;

  ctx.fillStyle = textColor;
  ctx.globalAlpha = 0.15;
  ctx.fillRect(barX, barY, barWidth, barHeight);
  ctx.globalAlpha = 1;
  ctx.fillStyle = settings.color;
  ctx.fillRect(barX, barY, barWidth * state.totalProgress, barHeight);

  drawCountdownLabel(ctx, width, barY + unit * 0.07, unit, textColor, 0.7);
}

function drawCountdownPop(ctx, width, height, unit, state) {
  const centerX = width / 2;
  const centerY = height / 2;
  const textColor = contrastColor(settings.bg);
  const u = state.stepProgress;

  const rippleAmount = easeOut(progress(u, 0, 0.6));
  ctx.strokeStyle = settings.color;
  ctx.lineWidth = unit * 0.012 * (1 - rippleAmount) + 1;
  ctx.globalAlpha = (1 - rippleAmount) * 0.9;
  ctx.beginPath();
  ctx.arc(centerX, centerY, unit * (0.12 + 0.36 * rippleAmount), 0, Math.PI * 2);
  ctx.stroke();

  const rayAmount = easeOut(progress(u, 0, 0.5));
  const rayCount = 16;
  ctx.globalAlpha = 1 - rayAmount;
  ctx.lineWidth = unit * 0.008;
  ctx.lineCap = 'round';
  for (let i = 0; i < rayCount; i++) {
    const angle = (i / rayCount) * Math.PI * 2;
    const inner = unit * (0.2 + 0.22 * rayAmount);
    const length = unit * (i % 2 ? 0.07 : 0.04) * (1 - rayAmount * 0.6);
    ctx.beginPath();
    ctx.moveTo(centerX + Math.cos(angle) * inner, centerY + Math.sin(angle) * inner);
    ctx.lineTo(centerX + Math.cos(angle) * (inner + length), centerY + Math.sin(angle) * (inner + length));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  const scale = 0.35 + 0.65 * easeOutBack(progress(u, 0, 0.3));
  drawWithAlpha(ctx, 1 - progress(u, 0.88, 1), () => {
    ctx.translate(centerX, centerY);
    ctx.scale(scale, scale);
    ctx.fillStyle = textColor;
    ctx.font = '900 ' + unit * 0.46 + 'px ' + FONT_FAMILY;
    ctx.fillText(String(state.number), 0, 0);
  });

  drawCountdownLabel(ctx, width, centerY + unit * 0.42, unit, textColor, 0.7);
}

function drawCountdownLiquid(ctx, width, height, unit, state) {
  const centerX = width / 2;
  const centerY = height / 2;
  const size = unit * 0.62;
  const text = String(state.number);

  ctx.font = '900 ' + size + 'px ' + FONT_FAMILY;
  const textWidth = ctx.measureText(text).width;

  const top = centerY - size * 0.42;
  const bottom = centerY + size * 0.42;
  const level = bottom - (bottom - top) * state.stepProgress;
  const waveStart = centerX - textWidth / 2 - size * 0.1;
  const waveEnd = centerX + textWidth / 2 + size * 0.1;

  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, unit * 0.01);
  ctx.strokeStyle = settings.color;
  ctx.strokeText(text, centerX, centerY);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(waveStart, centerY + size);
  for (let x = waveStart; x <= waveEnd; x += 6) {
    ctx.lineTo(x, level + Math.sin(x / (size * 0.12) + state.time * 6) * size * 0.025);
  }
  ctx.lineTo(waveEnd, centerY + size);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = settings.color;
  ctx.fillText(text, centerX, centerY);
  ctx.restore();

  drawCountdownLabel(ctx, width, centerY + size * 0.62, unit, contrastColor(settings.bg), 0.7);
}

const COUNTDOWN_STYLES = {
  film: { label: 'Film leader (classic)', draw: drawCountdownFilm },
  digital: { label: 'Digital LED (classic)', draw: drawCountdownDigital },
  ring: { label: 'Progress ring (modern)', draw: drawCountdownRing },
  slide: { label: 'Slide and bar (modern)', draw: drawCountdownSlide },
  pop: { label: 'Pop burst (creative)', draw: drawCountdownPop },
  liquid: { label: 'Liquid fill (creative)', draw: drawCountdownLiquid },
};

const countdownStyleOptions = Object.entries(COUNTDOWN_STYLES).map(([id, style]) => [id, style.label]);

function drawCountdown(ctx, width, height, time, duration) {
  const state = getCountdownState(time, duration);
  const unit = Math.min(width, height);
  const style = COUNTDOWN_STYLES[settings.style] || COUNTDOWN_STYLES.film;

  ctx.save();
  ctx.direction = 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  style.draw(ctx, width, height, unit, state);
  ctx.restore();
}


function containsArabic(text) {
  return /[\u0600-\u06FF]/.test(text);
}

function noise(seed) {
  const value = Math.sin(seed * 12.9898) * 43758.5453;
  return value - Math.floor(value);
}

function wrapText(ctx, text, size, weight, maxWidth) {
  ctx.font = weight + ' ' + size + 'px ' + FONT_FAMILY;
  const lines = [];
  let line = '';

  text.split(/\s+/).filter(Boolean).forEach((word) => {
    const candidate = line ? line + ' ' + word : word;
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  });

  if (line) lines.push(line);
  return lines;
}

function layoutParagraph(ctx, text, maxWidth, maxHeight, startSize, weight) {
  let size = startSize;
  let lines = wrapText(ctx, text, size, weight, maxWidth);

  while (size > startSize * 0.3 && lines.length * size * 1.35 > maxHeight) {
    size *= 0.92;
    lines = wrapText(ctx, text, size, weight, maxWidth);
  }
  return { lines, size };
}

function drawGlassPanel(ctx, x, y, width, height, radius) {
  const isLight = luminance(settings.bg) > 0.5;
  const blur = height * 0.12;

  ctx.save();
  roundedRectPath(ctx, x, y, width, height, radius);
  ctx.fillStyle = isLight ? '#ffffff' : 'rgba(255, 255, 255, 0.12)';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.25)';
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = blur * 0.3;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  if (!isLight) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = Math.max(1, height * 0.01);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSpacedLabel(ctx, text, x, y, size, color, alpha, maxWidth) {
  if (!text) return;
  const upper = text.toUpperCase();

  setLetterSpacing(ctx, size * 0.18, upper);
  const fit = fitText(ctx, upper, size, 600, maxWidth);

  drawWithAlpha(ctx, alpha, () => {
    setLetterSpacing(ctx, fit.size * 0.18, upper);
    ctx.textAlign = 'center';
    ctx.fillStyle = color;
    ctx.font = '600 ' + fit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(upper, x, y);
  });
}


function getTitleLayout(ctx, width, height, unit) {
  const title = (settings.text || '').trim() || ' ';
  const subtitle = (settings.subtitle || '').trim();
  const maxWidth = width * 0.86;
  const fit = fitText(ctx, title, unit * 0.12, 800, maxWidth);

  return {
    unit,
    title,
    subtitle,
    maxWidth,
    size: fit.size,
    textWidth: fit.width,
    centerX: width / 2,
    centerY: height * (subtitle ? 0.46 : 0.5),
  };
}

function getTitleWords(ctx, layout) {
  ctx.font = '800 ' + layout.size + 'px ' + FONT_FAMILY;
  const words = layout.title.split(/\s+/).filter(Boolean);
  const widths = words.map((word) => ctx.measureText(word).width);
  const spaceWidth = ctx.measureText(' ').width;
  const total = widths.reduce((sum, w) => sum + w, 0) + spaceWidth * Math.max(0, words.length - 1);
  return { words, widths, spaceWidth, total };
}

function drawTitleSubtitle(ctx, layout, time, duration, delay) {
  if (!layout.subtitle) return;

  const fit = fitText(ctx, layout.subtitle, layout.size * 0.36, 400, layout.maxWidth);
  const amountIn = animationIn(time, delay);
  const alpha = amountIn * (1 - animationOut(time, duration, 0)) * 0.75;

  drawWithAlpha(ctx, alpha, () => {
    ctx.textAlign = 'center';
    ctx.fillStyle = contrastColor(settings.bg);
    ctx.font = '400 ' + fit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(layout.subtitle, layout.centerX, layout.centerY + layout.size * 0.95 + (1 - amountIn) * fit.size * 0.6);
  });
}

function drawTitleTypewriter(ctx, width, height, time, duration, layout) {
  const { title, size, textWidth, centerX, centerY } = layout;
  const typingTime = Math.min(duration * 0.6, Math.max(0.8, [...title].length * 0.07));
  const typed = progress(time, 0.3, 0.3 + typingTime);
  const left = centerX - textWidth / 2;
  let visibleWidth = 0;

  drawWithAlpha(ctx, 1 - animationOut(time, duration, 0), () => {
    ctx.textAlign = 'left';
    ctx.fillStyle = contrastColor(settings.bg);
    ctx.font = '800 ' + size + 'px ' + FONT_FAMILY;

    if (containsArabic(title)) {
      visibleWidth = textWidth * typed;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, centerY - size, visibleWidth, size * 2);
      ctx.clip();
      ctx.fillText(title, left, centerY);
      ctx.restore();
    } else {
      const characters = [...title];
      const shown = characters.slice(0, Math.floor(characters.length * typed)).join('');
      ctx.fillText(shown, left, centerY);
      visibleWidth = ctx.measureText(shown).width;
    }

    if (typed < 1 || Math.floor(time * 2) % 2 === 0) {
      ctx.fillStyle = settings.color;
      ctx.fillRect(left + visibleWidth + size * 0.06, centerY - size * 0.45, Math.max(3, size * 0.06), size * 0.9);
    }
  });

  drawTitleSubtitle(ctx, layout, time, duration, 0.3 + typingTime);
}

function drawTitleWords(ctx, width, height, time, duration, layout) {
  const { size, centerX, centerY } = layout;
  const textColor = contrastColor(settings.bg);
  const { words, widths, spaceWidth, total } = getTitleWords(ctx, layout);
  const step = Math.min(0.25, duration * 0.5 / Math.max(1, words.length));
  const fadeOut = 1 - animationOut(time, duration, 0);
  let x = centerX - total / 2;

  words.forEach((word, index) => {
    const start = 0.2 + index * step;
    const pop = easeOutBack(progress(time, start, start + 0.5));
    const alpha = progress(time, start, start + 0.2) * fadeOut;
    const wordX = x + widths[index] / 2;

    drawWithAlpha(ctx, alpha, () => {
      ctx.translate(wordX, centerY + (1 - pop) * size * 0.3);
      ctx.rotate((1 - pop) * (index % 2 ? 0.12 : -0.12));
      ctx.scale(pop, pop);
      ctx.textAlign = 'center';
      ctx.fillStyle = words.length > 1 && index === words.length - 1 ? settings.color : textColor;
      ctx.font = '800 ' + size + 'px ' + FONT_FAMILY;
      ctx.fillText(word, 0, 0);
    });

    x += widths[index] + spaceWidth;
  });

  drawTitleSubtitle(ctx, layout, time, duration, 0.3 + words.length * step);
}

function drawTitleMask(ctx, width, height, time, duration, layout) {
  const { size, centerX, centerY } = layout;
  const { words, widths, spaceWidth, total } = getTitleWords(ctx, layout);
  const step = Math.min(0.2, duration * 0.4 / Math.max(1, words.length));
  let x = centerX - total / 2;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, centerY - size * 0.62, width, size * 1.24);
  ctx.clip();
  ctx.textAlign = 'center';
  ctx.fillStyle = contrastColor(settings.bg);
  ctx.font = '800 ' + size + 'px ' + FONT_FAMILY;

  words.forEach((word, index) => {
    const start = 0.15 + index * step;
    const rise = easeOut(progress(time, start, start + 0.6));
    const leave = easeInOut(progress(time, duration - 0.7 + index * 0.05, duration - 0.2 + index * 0.05));
    ctx.fillText(word, x + widths[index] / 2, centerY + (1 - rise) * size * 1.1 - leave * size * 1.1);
    x += widths[index] + spaceWidth;
  });
  ctx.restore();

  const lineAmount = easeOut(progress(time, 0.1, 0.9)) * (1 - easeInOut(progress(time, duration - 0.7, duration - 0.1)));
  if (lineAmount > 0.001) {
    ctx.fillStyle = settings.color;
    ctx.fillRect(centerX - total * lineAmount / 2, centerY + size * 0.7, total * lineAmount, Math.max(3, size * 0.05));
  }

  drawTitleSubtitle(ctx, layout, time, duration, 0.3 + words.length * step);
}

function drawTitleGlitch(ctx, width, height, time, duration, layout) {
  const { title, size, centerX, centerY, unit } = layout;
  const isLight = luminance(settings.bg) > 0.5;
  const frameIndex = Math.floor(time * 24);
  const intro = 1 - progress(time, 0, 0.9);
  const burst = noise(Math.floor(time * 6) + 3) > 0.82 ? 0.7 : 0;
  const intensity = Math.max(intro, burst);
  const shake = (noise(frameIndex * 1.7) - 0.5) * unit * 0.06 * intensity;
  const alpha = progress(time, 0, 0.15) * (1 - animationOut(time, duration, 0));

  drawWithAlpha(ctx, alpha, () => {
    ctx.textAlign = 'center';
    ctx.font = '800 ' + size + 'px ' + FONT_FAMILY;

    if (intensity > 0.02) {
      ctx.globalCompositeOperation = isLight ? 'multiply' : 'screen';
      ctx.fillStyle = '#00e5ff';
      ctx.fillText(title, centerX - shake - size * 0.02 * intensity, centerY);
      ctx.fillStyle = '#ff2d95';
      ctx.fillText(title, centerX + shake + size * 0.02 * intensity, centerY);
      ctx.globalCompositeOperation = 'source-over';
    }

    ctx.fillStyle = contrastColor(settings.bg);
    ctx.fillText(title, centerX, centerY);

    if (intensity > 0.1) {
      for (let i = 0; i < 3; i++) {
        const bandY = centerY - size * 0.5 + noise(frameIndex + i * 7) * size;
        const offset = (noise(frameIndex * 3 + i) - 0.5) * size * 0.4 * intensity;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, bandY, width, size * 0.12);
        ctx.clip();
        ctx.fillStyle = settings.color;
        ctx.fillText(title, centerX + offset, centerY);
        ctx.restore();
      }
    }
  });

  drawTitleSubtitle(ctx, layout, time, duration, 0.6);
}

const TITLE_STYLES = {
  words: { label: 'Word pop', draw: drawTitleWords },
  typewriter: { label: 'Typewriter', draw: drawTitleTypewriter },
  mask: { label: 'Slide mask', draw: drawTitleMask },
  glitch: { label: 'Glitch', draw: drawTitleGlitch },
};

const titleStyleOptions = Object.entries(TITLE_STYLES).map(([id, style]) => [id, style.label]);

function drawTitle(ctx, width, height, time, duration) {
  const unit = Math.min(width, height);
  const style = TITLE_STYLES[settings.style] || TITLE_STYLES.words;

  ctx.save();
  ctx.direction = 'ltr';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  style.draw(ctx, width, height, time, duration, getTitleLayout(ctx, width, height, unit));
  ctx.restore();
}


function getCounterState(time, duration) {
  const start = num(settings.startAt, 0);
  const target = num(settings.target, 0);
  const amount = motionProgress(time, duration);
  const decimals = clamp(Math.round(num(settings.decimals, 0)), 0, 6);
  const separator = settings.separator || 'comma';
  const format = (value) => fmtNumber(value, decimals, separator);
  const prefix = settings.prefix || '';
  const suffix = settings.suffix || '';
  const widest = [format(start), format(target)].reduce((a, b) => (b.length > a.length ? b : a));

  return {
    time,
    amount,
    text: prefix + format(start + (target - start) * amount) + suffix,
    finalText: prefix + widest + suffix,
    label: (settings.label || '').trim(),
  };
}

function drawTabularNumber(ctx, text, finalText, centerX, centerY, size, weight, maxWidth) {
  const measureCells = (value, fontSize) => {
    ctx.font = weight + ' ' + fontSize + 'px ' + FONT_FAMILY;
    const digitWidth = ctx.measureText('0').width;
    return [...value].map((char) => (/\d/.test(char) ? digitWidth : ctx.measureText(char).width));
  };
  const sum = (values) => values.reduce((total, value) => total + value, 0);

  let fontSize = size;
  const finalTotal = sum(measureCells(finalText, fontSize));
  if (finalTotal > maxWidth) fontSize *= maxWidth / finalTotal;

  const widths = measureCells(text, fontSize);
  const total = sum(widths);
  let x = centerX - total / 2;

  ctx.textAlign = 'center';
  [...text].forEach((char, index) => {
    ctx.fillText(char, x + widths[index] / 2, centerY);
    x += widths[index];
  });

  return { fontSize, total, finalTotal: finalTotal * fontSize / size };
}

function drawCounterBig(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const centerX = width / 2;
  const centerY = height * 0.5;

  ctx.fillStyle = textColor;
  const result = drawTabularNumber(ctx, state.text, state.finalText, centerX, centerY, unit * 0.22, 800, width * 0.86);

  ctx.fillStyle = settings.color;
  const lineWidth = result.finalTotal * state.amount;
  ctx.fillRect(centerX - result.finalTotal / 2, centerY + result.fontSize * 0.62, lineWidth, Math.max(4, result.fontSize * 0.05));

  drawSpacedLabel(ctx, state.label, centerX, centerY - result.fontSize * 0.78, result.fontSize * 0.25, settings.color, 1, width * 0.86);
}

function drawCounterGauge(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const centerX = width / 2;
  const centerY = height * 0.62;
  const radius = unit * 0.32;

  ctx.lineCap = 'round';
  ctx.lineWidth = unit * 0.045;

  ctx.strokeStyle = textColor;
  ctx.globalAlpha = 0.12;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, Math.PI, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  if (state.amount > 0.002) {
    ctx.strokeStyle = settings.color;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, Math.PI, Math.PI + Math.PI * state.amount);
    ctx.stroke();
  }

  ctx.fillStyle = textColor;
  drawTabularNumber(ctx, state.text, state.finalText, centerX, centerY - radius * 0.22, radius * 0.55, 800, radius * 1.45);
  drawSpacedLabel(ctx, state.label, centerX, centerY + unit * 0.09, unit * 0.035, settings.color, 1, width * 0.8);
}

function drawCounterCard(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const cardWidth = Math.min(width * 0.86, unit * 1.3);
  const cardHeight = Math.min(cardWidth * 0.3, unit * 0.4);
  const left = (width - cardWidth) / 2;
  const top = height / 2 - cardHeight / 2;
  const centerY = height / 2;
  const padding = cardHeight * 0.2;
  const iconSize = cardHeight - padding * 2;
  const iconX = left + padding + iconSize / 2;

  drawGlassPanel(ctx, left, top, cardWidth, cardHeight, cardHeight * 0.3);

  if (imageState.img) {
    drawAvatar(ctx, '', iconX, centerY, iconSize);
  } else {
    ctx.beginPath();
    ctx.arc(iconX, centerY, iconSize / 2, 0, Math.PI * 2);
    ctx.fillStyle = settings.color;
    ctx.fill();

    const arrow = iconSize * 0.24;
    ctx.beginPath();
    ctx.moveTo(iconX, centerY - arrow * 1.1);
    ctx.lineTo(iconX + arrow * 0.9, centerY - arrow * 0.1);
    ctx.lineTo(iconX + arrow * 0.35, centerY - arrow * 0.1);
    ctx.lineTo(iconX + arrow * 0.35, centerY + arrow * 1.1);
    ctx.lineTo(iconX - arrow * 0.35, centerY + arrow * 1.1);
    ctx.lineTo(iconX - arrow * 0.35, centerY - arrow * 0.1);
    ctx.lineTo(iconX - arrow * 0.9, centerY - arrow * 0.1);
    ctx.closePath();
    ctx.fillStyle = contrastColor(settings.color);
    ctx.fill();
  }

  const areaLeft = left + padding * 2 + iconSize;
  const areaWidth = cardWidth - (areaLeft - left) - padding;
  const areaCenter = areaLeft + areaWidth / 2;
  const numberY = state.label ? centerY - iconSize * 0.12 : centerY;

  ctx.fillStyle = textColor;
  drawTabularNumber(ctx, state.text, state.finalText, areaCenter, numberY, iconSize * 0.8, 800, areaWidth);

  if (state.label) {
    const fit = fitText(ctx, state.label, iconSize * 0.24, 500, areaWidth);
    ctx.globalAlpha = 0.7;
    ctx.font = '500 ' + fit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(state.label, areaCenter, centerY + iconSize * 0.4);
    ctx.globalAlpha = 1;
  }
}

const COUNTER_STYLES = {
  big: { label: 'Big number', draw: drawCounterBig },
  gauge: { label: 'Gauge', draw: drawCounterGauge },
  card: { label: 'Stat card', draw: drawCounterCard },
};

const counterStyleOptions = Object.entries(COUNTER_STYLES).map(([id, style]) => [id, style.label]);

function drawCounter(ctx, width, height, time, duration) {
  const unit = Math.min(width, height);
  const style = COUNTER_STYLES[settings.style] || COUNTER_STYLES.big;
  const amountIn = animationIn(time, 0);
  const alpha = amountIn * (1 - animationOut(time, duration, 0));

  ctx.save();
  ctx.direction = 'ltr';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  drawWithAlpha(ctx, alpha, () => {
    ctx.translate(0, (1 - amountIn) * unit * 0.06);
    style.draw(ctx, width, height, unit, getCounterState(time, duration));
  });
  ctx.restore();
}


function getSubscribeTimeline(time, duration) {
  const custom = num(settings.clickAt, 0);
  const clickAt = custom > 0 ? custom : Math.min(duration * 0.4, 2.5);
  const sinceBell = time - clickAt - 0.4;

  return {
    time,
    cursorProgress: easeInOut(progress(time, clickAt - 0.9, clickAt)),
    cursorAlpha: progress(time, clickAt - 1.0, clickAt - 0.8) * (1 - progress(time, clickAt + 0.5, clickAt + 0.8)),
    press: Math.sin(Math.PI * progress(time, clickAt, clickAt + 0.3)),
    doneAmount: easeOut(progress(time, clickAt + 0.1, clickAt + 0.5)),
    rippleAmount: progress(time, clickAt, clickAt + 0.6),
    swing: sinceBell > 0 ? Math.sin(sinceBell * 18) * 0.5 * Math.exp(-sinceBell * 1.1) : 0,
  };
}

function drawBell(ctx, x, y, size, swing, color) {
  ctx.save();
  ctx.translate(x, y - size * 0.5);
  ctx.rotate(swing);
  ctx.translate(0, size * 0.5);
  ctx.scale(size, size);
  ctx.fillStyle = color;

  // top knob
  ctx.beginPath();
  ctx.arc(0, -0.44, 0.055, 0, Math.PI * 2);
  ctx.fill();

  // dome with flared rim
  ctx.beginPath();
  ctx.moveTo(0, -0.4);
  ctx.bezierCurveTo(0.2, -0.4, 0.29, -0.24, 0.29, -0.05);
  ctx.bezierCurveTo(0.29, 0.1, 0.33, 0.17, 0.42, 0.24);
  ctx.quadraticCurveTo(0.47, 0.28, 0.43, 0.31);
  ctx.lineTo(-0.43, 0.31);
  ctx.quadraticCurveTo(-0.47, 0.28, -0.42, 0.24);
  ctx.bezierCurveTo(-0.33, 0.17, -0.29, 0.1, -0.29, -0.05);
  ctx.bezierCurveTo(-0.29, -0.24, -0.2, -0.4, 0, -0.4);
  ctx.closePath();
  ctx.fill();

  // clapper
  ctx.beginPath();
  ctx.arc(0, 0.42, 0.075, 0, Math.PI * 2);
  ctx.fill();

  // soft highlight
  ctx.globalAlpha *= 0.28;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 0.035;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.17, -0.22);
  ctx.quadraticCurveTo(-0.21, -0.1, -0.2, 0.05);
  ctx.stroke();
  ctx.restore();
}

function drawSubscribeButton(ctx, x, y, width, height, timeline, label, doneLabel) {
  const isLight = luminance(settings.bg) > 0.5;
  const baseAlpha = ctx.globalAlpha;
  const scale = 1 - 0.06 * timeline.press;
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const labelFit = fitText(ctx, label, height * 0.4, 700, width * 0.84);
  const doneFit = fitText(ctx, doneLabel, height * 0.4, 700, width * 0.84);

  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.scale(scale, scale);
  ctx.translate(-centerX, -centerY);

  roundedRectPath(ctx, x, y, width, height, height / 2);
  ctx.globalAlpha = baseAlpha * (1 - timeline.doneAmount);
  ctx.fillStyle = settings.color;
  ctx.fill();

  roundedRectPath(ctx, x, y, width, height, height / 2);
  ctx.globalAlpha = baseAlpha * timeline.doneAmount;
  ctx.fillStyle = isLight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.18)';
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.globalAlpha = baseAlpha * (1 - timeline.doneAmount);
  ctx.fillStyle = contrastColor(settings.color);
  ctx.font = '700 ' + labelFit.size + 'px ' + FONT_FAMILY;
  ctx.fillText(label, centerX, centerY);

  ctx.globalAlpha = baseAlpha * timeline.doneAmount;
  ctx.fillStyle = contrastColor(settings.bg);
  ctx.font = '700 ' + doneFit.size + 'px ' + FONT_FAMILY;
  ctx.fillText(doneLabel, centerX, centerY);
  ctx.restore();
}

function drawSubscribeCursor(ctx, timeline, startX, startY, targetX, targetY, size) {
  if (timeline.cursorAlpha <= 0.001) return;

  const baseAlpha = ctx.globalAlpha;
  const x = startX + (targetX - startX) * timeline.cursorProgress;
  const y = startY + (targetY - startY) * timeline.cursorProgress;
  const ripple = timeline.rippleAmount;

  ctx.save();
  if (ripple > 0 && ripple < 1) {
    ctx.globalAlpha = baseAlpha * (1 - ripple) * 0.6;
    ctx.strokeStyle = contrastColor(settings.bg);
    ctx.lineWidth = size * 0.12;
    ctx.beginPath();
    ctx.arc(targetX, targetY, size * (0.3 + 1.6 * ripple), 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.globalAlpha = baseAlpha * timeline.cursorAlpha;
  ctx.translate(x, y);
  ctx.scale(size, size);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 0.95);
  ctx.lineTo(0.22, 0.74);
  ctx.lineTo(0.37, 1.1);
  ctx.lineTo(0.52, 1.04);
  ctx.lineTo(0.37, 0.69);
  ctx.lineTo(0.68, 0.69);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 0.05;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#111111';
  ctx.stroke();
  ctx.restore();
}

function drawSubscribeCard(ctx, width, height, unit, timeline, info) {
  const textColor = contrastColor(settings.bg);
  const cardWidth = Math.min(width * 0.88, unit * 1.3);
  const cardHeight = cardWidth * 0.22;
  const left = (width - cardWidth) / 2;
  const top = height / 2 - cardHeight / 2;
  const centerY = height / 2;
  const padding = cardHeight * 0.22;
  const avatarSize = cardHeight - padding * 2;
  const avatarX = left + padding + avatarSize / 2;
  const buttonWidth = cardWidth * 0.3;
  const buttonHeight = cardHeight * 0.4;
  const buttonX = left + cardWidth - padding - buttonWidth;
  const buttonY = centerY - buttonHeight / 2;
  const bellSize = cardHeight * 0.42;
  const bellX = buttonX - padding * 0.8 - bellSize / 2;
  const nameX = left + padding + avatarSize + padding * 0.8;

  drawGlassPanel(ctx, left, top, cardWidth, cardHeight, cardHeight * 0.3);

  drawAvatar(ctx, info.name, avatarX, centerY, avatarSize);

  const nameFit = fitText(ctx, info.name, cardHeight * 0.26, 700, bellX - bellSize / 2 - padding * 0.5 - nameX);
  ctx.textAlign = 'left';
  ctx.fillStyle = textColor;
  ctx.font = '700 ' + nameFit.size + 'px ' + FONT_FAMILY;
  ctx.fillText(info.name, nameX, centerY);

  drawWithAlpha(ctx, 0.45 + 0.55 * timeline.doneAmount, () => {
    drawBell(ctx, bellX, centerY, bellSize, timeline.swing, timeline.doneAmount > 0.5 ? settings.color : textColor);
  });

  drawSubscribeButton(ctx, buttonX, buttonY, buttonWidth, buttonHeight, timeline, info.button, info.doneText);
  drawSubscribeCursor(ctx, timeline, buttonX + buttonWidth * 0.9, buttonY + buttonHeight * 4, buttonX + buttonWidth * 0.6, buttonY + buttonHeight * 0.6, unit * 0.04);
}

function drawSubscribePill(ctx, width, height, unit, timeline, info) {
  const isLight = luminance(settings.bg) > 0.5;
  const pillWidth = Math.min(width * 0.7, unit * 0.95);
  const pillHeight = pillWidth * 0.2;
  const rowWidth = pillWidth + pillHeight * 1.3;
  const rowLeft = (width - rowWidth) / 2;
  const pillY = height * 0.54 - pillHeight / 2;
  const circleX = rowLeft + pillWidth + pillHeight * 0.3 + pillHeight / 2;
  const circleY = pillY + pillHeight / 2;

  const nameFit = fitText(ctx, info.name, pillHeight * 0.5, 700, width * 0.86);
  ctx.textAlign = 'center';
  ctx.fillStyle = contrastColor(settings.bg);
  ctx.font = '700 ' + nameFit.size + 'px ' + FONT_FAMILY;
  ctx.fillText(info.name, width / 2, pillY - pillHeight * 0.75);

  drawSubscribeButton(ctx, rowLeft, pillY, pillWidth, pillHeight, timeline, info.button, info.doneText);

  ctx.beginPath();
  ctx.arc(circleX, circleY, pillHeight / 2, 0, Math.PI * 2);
  ctx.fillStyle = isLight ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.16)';
  ctx.fill();

  drawWithAlpha(ctx, 0.5 + 0.5 * timeline.doneAmount, () => {
    drawBell(ctx, circleX, circleY + pillHeight * 0.02, pillHeight * 0.5, timeline.swing, timeline.doneAmount > 0.5 ? settings.color : contrastColor(settings.bg));
  });

  drawSubscribeCursor(ctx, timeline, rowLeft + pillWidth * 0.95, pillY + pillHeight * 4, rowLeft + pillWidth * 0.62, pillY + pillHeight * 0.65, unit * 0.045);
}

function drawSubscribeBellFocus(ctx, width, height, unit, timeline, info) {
  const size = unit * 0.3;
  const bellX = width / 2;
  const bellY = height * 0.4;
  const cycle = timeline.time % 2.4;
  const ring = Math.exp(-cycle * 1.1);
  const swing = Math.sin(timeline.time * 16) * 0.45 * ring;

  ctx.lineCap = 'round';
  ctx.strokeStyle = settings.color;
  ctx.lineWidth = size * 0.05;
  for (let i = 1; i <= 3; i++) {
    const radius = size * (0.55 + 0.18 * i);
    ctx.globalAlpha *= 1;
    drawWithAlpha(ctx, ring * (1 - i * 0.25), () => {
      ctx.beginPath();
      ctx.arc(bellX, bellY, radius, -0.55, 0.55);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(bellX, bellY, radius, Math.PI - 0.55, Math.PI + 0.55);
      ctx.stroke();
    });
  }

  drawBell(ctx, bellX, bellY, size, swing, settings.color);

  const nameFit = fitText(ctx, info.name, unit * 0.06, 700, width * 0.86);
  ctx.textAlign = 'center';
  ctx.fillStyle = contrastColor(settings.bg);
  ctx.font = '700 ' + nameFit.size + 'px ' + FONT_FAMILY;
  ctx.fillText(info.name, bellX, bellY + size * 0.85);

  const buttonWidth = Math.min(width * 0.6, unit * 0.7);
  const buttonHeight = buttonWidth * 0.2;
  drawSubscribeButton(ctx, (width - buttonWidth) / 2, bellY + size * 0.85 + unit * 0.09, buttonWidth, buttonHeight, { press: 0, doneAmount: 0 }, info.button, info.doneText);
}

const SUBSCRIBE_STYLES = {
  card: { label: 'Channel card', draw: drawSubscribeCard },
  pill: { label: 'Pill button', draw: drawSubscribePill },
  bell: { label: 'Ringing bell', draw: drawSubscribeBellFocus },
};

const subscribeStyleOptions = Object.entries(SUBSCRIBE_STYLES).map(([id, style]) => [id, style.label]);

function drawSubscribe(ctx, width, height, time, duration) {
  const unit = Math.min(width, height);
  const style = SUBSCRIBE_STYLES[settings.style] || SUBSCRIBE_STYLES.card;
  const amountIn = animationIn(time, 0);
  const info = {
    name: (settings.name || '').trim() || ' ',
    button: (settings.button || '').trim() || 'SUBSCRIBE',
    doneText: (settings.doneText || '').trim() || 'SUBSCRIBED',
  };

  ctx.save();
  ctx.direction = 'ltr';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  drawWithAlpha(ctx, amountIn * (1 - animationOut(time, duration, 0)), () => {
    ctx.translate(0, (1 - amountIn) * unit * 0.06);
    style.draw(ctx, width, height, unit, getSubscribeTimeline(time, duration), info);
  });
  ctx.restore();
}


function drawQuoteLines(ctx, lines, size, x, y, align, time, duration, delay) {
  ctx.textAlign = align;
  ctx.font = '600 ' + size + 'px ' + FONT_FAMILY;
  ctx.fillStyle = contrastColor(settings.bg);

  lines.forEach((line, index) => {
    const start = delay + index * 0.15;
    const amount = easeOut(progress(time, start, start + 0.5));
    drawWithAlpha(ctx, amount * (1 - animationOut(time, duration, 0)), () => {
      ctx.fillText(line, x, y + (index + 0.5) * size * 1.35 + (1 - amount) * size * 0.5);
    });
  });
}

function drawQuoteAuthor(ctx, text, size, x, y, align, color, time, duration, delay) {
  if (!text) return;
  const amount = easeOut(progress(time, delay, delay + 0.5));
  drawWithAlpha(ctx, amount * (1 - animationOut(time, duration, 0)), () => {
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.font = '700 ' + size + 'px ' + FONT_FAMILY;
    ctx.fillText(text, x, y + (1 - amount) * size * 0.5);
  });
}

function drawQuoteCentered(ctx, width, height, unit, time, duration, info) {
  const centerX = width / 2;
  const maxWidth = width * 0.78;
  const markSize = unit * 0.22;
  const markHeight = markSize * 0.45;
  const authorText = info.author ? '— ' + info.author : '';
  const authorFit = fitText(ctx, authorText || ' ', unit * 0.04, 700, maxWidth);
  const authorHeight = info.author ? authorFit.size * 2.6 : 0;
  const paragraph = layoutParagraph(ctx, info.quote, maxWidth, height * 0.5, unit * 0.065, 600);
  const blockHeight = paragraph.lines.length * paragraph.size * 1.35;
  const totalHeight = markHeight + blockHeight + authorHeight;
  const top = height / 2 - totalHeight / 2;
  const linesDelay = 0.3;
  const authorDelay = linesDelay + paragraph.lines.length * 0.15 + 0.2;

  drawWithAlpha(ctx, easeOut(progress(time, 0, 0.5)) * (1 - animationOut(time, duration, 0)), () => {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = settings.color;
    ctx.font = '800 ' + markSize + 'px ' + FONT_FAMILY;
    ctx.fillText('\u201C', centerX, top + markSize * 0.75);
    ctx.textBaseline = 'middle';
  });

  drawQuoteLines(ctx, paragraph.lines, paragraph.size, centerX, top + markHeight, 'center', time, duration, linesDelay);

  const lineAmount = easeOut(progress(time, authorDelay - 0.1, authorDelay + 0.5)) * (1 - animationOut(time, duration, 0));
  const lineY = top + markHeight + blockHeight + authorFit.size * 0.4;
  if (info.author && lineAmount > 0.001) {
    ctx.fillStyle = settings.color;
    ctx.fillRect(centerX - unit * 0.06 * lineAmount, lineY, unit * 0.12 * lineAmount, Math.max(3, unit * 0.004));
  }

  drawQuoteAuthor(ctx, authorText, authorFit.size, centerX, lineY + authorFit.size * 1.2, 'center', settings.color, time, duration, authorDelay);
}

function drawQuoteBar(ctx, width, height, unit, time, duration, info) {
  const margin = width * 0.1;
  const barWidth = Math.max(4, unit * 0.012);
  const gap = unit * 0.04;
  const maxWidth = width - margin * 2 - barWidth - gap;
  const authorText = info.author ? '— ' + info.author : '';
  const authorFit = fitText(ctx, authorText || ' ', unit * 0.04, 700, maxWidth);
  const authorHeight = info.author ? authorFit.size * 2 : 0;
  const paragraph = layoutParagraph(ctx, info.quote, maxWidth, height * 0.55, unit * 0.06, 600);
  const blockHeight = paragraph.lines.length * paragraph.size * 1.35;
  const totalHeight = blockHeight + authorHeight;
  const top = height / 2 - totalHeight / 2;
  const barX = info.isRtl ? width - margin - barWidth : margin;
  const textX = info.isRtl ? barX - gap : barX + barWidth + gap;
  const align = info.isRtl ? 'right' : 'left';

  const barAmount = easeOut(progress(time, 0, 0.7)) * (1 - easeInOut(progress(time, duration - 0.7, duration)));
  if (barAmount > 0.001) {
    ctx.fillStyle = settings.color;
    ctx.fillRect(barX, top + totalHeight * (1 - barAmount) / 2, barWidth, totalHeight * barAmount);
  }

  drawQuoteLines(ctx, paragraph.lines, paragraph.size, textX, top, align, time, duration, 0.3);
  drawQuoteAuthor(ctx, authorText, authorFit.size, textX, top + blockHeight + authorFit.size * 0.9, align, settings.color, time, duration, 0.5 + paragraph.lines.length * 0.15);
}

function drawQuoteCard(ctx, width, height, unit, time, duration, info) {
  const cardWidth = Math.min(width * 0.88, unit * 1.3);
  const padding = cardWidth * 0.06;
  const maxWidth = cardWidth - padding * 2;
  const markSize = unit * 0.09;
  const authorSize = unit * 0.036;
  const authorRow = authorSize * 2.6;
  const paragraph = layoutParagraph(ctx, info.quote, maxWidth, height * 0.85 - padding * 2 - markSize - authorRow - padding, unit * 0.055, 600);
  const blockHeight = paragraph.lines.length * paragraph.size * 1.35;
  const cardHeight = padding + markSize + padding * 0.6 + blockHeight + padding * 0.6 + authorRow + padding * 0.6;
  const left = (width - cardWidth) / 2;
  const top = height / 2 - cardHeight / 2;
  const textX = info.isRtl ? left + cardWidth - padding : left + padding;
  const align = info.isRtl ? 'right' : 'left';
  const markX = info.isRtl ? left + cardWidth - padding - markSize / 2 : left + padding + markSize / 2;
  const markY = top + padding + markSize / 2;
  const cardIn = easeOut(progress(time, 0, 0.6));

  drawWithAlpha(ctx, cardIn * (1 - animationOut(time, duration, 0)), () => {
    ctx.translate(0, (1 - cardIn) * unit * 0.05);
    drawGlassPanel(ctx, left, top, cardWidth, cardHeight, unit * 0.04);

    ctx.beginPath();
    ctx.arc(markX, markY, markSize / 2, 0, Math.PI * 2);
    ctx.fillStyle = settings.color;
    ctx.fill();
    ctx.fillStyle = contrastColor(settings.color);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '800 ' + markSize * 0.95 + 'px ' + FONT_FAMILY;
    ctx.fillText('\u201C', markX, markY + markSize * 0.42);
    ctx.textBaseline = 'middle';
  });

  const textTop = top + padding + markSize + padding * 0.6;
  drawQuoteLines(ctx, paragraph.lines, paragraph.size, textX, textTop, align, time, duration, 0.4);

  const authorY = textTop + blockHeight + padding * 0.6 + authorRow / 2;
  const authorDelay = 0.6 + paragraph.lines.length * 0.15;
  if (info.author) {
    const initialsX = info.isRtl ? textX - authorSize : textX + authorSize;
    const amount = easeOut(progress(time, authorDelay, authorDelay + 0.5));
    drawWithAlpha(ctx, amount * (1 - animationOut(time, duration, 0)), () => {
      drawAvatar(ctx, info.author, initialsX, authorY, authorSize * 2);
    });
    const nameX = info.isRtl ? initialsX - authorSize * 1.5 : initialsX + authorSize * 1.5;
    drawQuoteAuthor(ctx, info.author, authorSize, nameX, authorY, align, contrastColor(settings.bg), time, duration, authorDelay);
  }
}

const QUOTE_STYLES = {
  centered: { label: 'Centered', draw: drawQuoteCentered },
  bar: { label: 'Side bar', draw: drawQuoteBar },
  card: { label: 'Card', draw: drawQuoteCard },
};

const quoteStyleOptions = Object.entries(QUOTE_STYLES).map(([id, style]) => [id, style.label]);

function drawQuote(ctx, width, height, time, duration) {
  const unit = Math.min(width, height);
  const style = QUOTE_STYLES[settings.style] || QUOTE_STYLES.centered;
  const info = {
    quote: (settings.quote || '').trim() || ' ',
    author: (settings.author || '').trim(),
  };
  info.isRtl = containsArabic(info.quote);

  ctx.save();
  ctx.direction = info.isRtl ? 'rtl' : 'ltr';
  ctx.textBaseline = 'middle';
  style.draw(ctx, width, height, unit, time, duration, info);
  ctx.restore();
}


function getProgressState(time, duration) {
  const from = num(settings.startAt, 0);
  const to = num(settings.to, 100);
  const value = from + (to - from) * motionProgress(time, duration);
  const decimals = clamp(Math.round(num(settings.decimals, 0)), 0, 4);

  return {
    time,
    amount: clamp01(value / 100),
    percent: fmtNumber(value, decimals, 'none') + (settings.sign === 'off' ? '' : '%'),
    label: (settings.label || '').trim(),
  };
}

function drawProgressBar(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const barWidth = Math.min(width * 0.8, unit * 1.4);
  const barHeight = unit * 0.05;
  const left = (width - barWidth) / 2;
  const top = height / 2 - barHeight / 2;
  const fillWidth = barWidth * state.amount;
  const textSize = unit * 0.045;

  roundedRectPath(ctx, left, top, barWidth, barHeight, barHeight / 2);
  ctx.fillStyle = textColor;
  ctx.globalAlpha = 0.12;
  ctx.fill();
  ctx.globalAlpha = 1;

  if (fillWidth > 0.01) {
    ctx.save();
    // clip to the track so the fill grows smoothly from nothing, with the left
    // end following the track's rounded corner and a rounded leading edge
    roundedRectPath(ctx, left, top, barWidth, barHeight, barHeight / 2);
    ctx.clip();
    roundedRectPath(ctx, left - barHeight, top, fillWidth + barHeight, barHeight, barHeight / 2);
    ctx.fillStyle = settings.color;
    ctx.fill();
    ctx.clip();
    const stripeX = left + ((state.time * 1.2) % 1.5 - 0.25) * fillWidth;
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(stripeX, top);
    ctx.lineTo(stripeX + barHeight * 2, top);
    ctx.lineTo(stripeX + barHeight, top + barHeight);
    ctx.lineTo(stripeX - barHeight, top + barHeight);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  ctx.fillStyle = textColor;
  ctx.textAlign = 'right';
  ctx.font = '800 ' + textSize * 1.2 + 'px ' + FONT_FAMILY;
  ctx.fillText(state.percent, left + barWidth, top - textSize * 1.2);

  if (state.label) {
    const fit = fitText(ctx, state.label, textSize, 600, barWidth * 0.6);
    ctx.textAlign = 'left';
    ctx.globalAlpha = 0.8;
    ctx.font = '600 ' + fit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(state.label, left, top - textSize * 1.2);
    ctx.globalAlpha = 1;
  }
}

function drawProgressRing(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const centerX = width / 2;
  const centerY = height * 0.47;
  const radius = unit * 0.28;
  const thickness = unit * 0.05;
  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + Math.PI * 2 * state.amount;

  ctx.lineCap = 'round';
  ctx.lineWidth = thickness;
  ctx.strokeStyle = textColor;
  ctx.globalAlpha = 0.12;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  if (state.amount > 0.002) {
    ctx.strokeStyle = settings.color;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, startAngle, endAngle);
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.beginPath();
    ctx.arc(centerX + Math.cos(endAngle) * radius, centerY + Math.sin(endAngle) * radius, thickness * 0.18, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = textColor;
  ctx.font = '800 ' + radius * 0.6 + 'px ' + FONT_FAMILY;
  ctx.textAlign = 'center';
  ctx.fillText(state.percent, centerX, centerY);

  drawSpacedLabel(ctx, state.label, centerX, centerY + radius + thickness + unit * 0.06, unit * 0.035, settings.color, 1, width * 0.8);
}

function drawProgressSegments(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const segments = 20;
  const rowWidth = Math.min(width * 0.8, unit * 1.4);
  const gap = rowWidth * 0.012;
  const segmentWidth = (rowWidth - gap * (segments - 1)) / segments;
  const segmentHeight = unit * 0.09;
  const left = (width - rowWidth) / 2;
  const top = height / 2 - segmentHeight / 2 + unit * 0.04;
  const filled = state.amount * segments;

  for (let i = 0; i < segments; i++) {
    const lit = clamp01(filled - i);
    const x = left + i * (segmentWidth + gap);

    roundedRectPath(ctx, x, top, segmentWidth, segmentHeight, segmentWidth * 0.2);
    ctx.fillStyle = textColor;
    ctx.globalAlpha = 0.1;
    ctx.fill();

    if (lit > 0) {
      roundedRectPath(ctx, x, top, segmentWidth, segmentHeight, segmentWidth * 0.2);
      ctx.fillStyle = settings.color;
      ctx.globalAlpha = lit;
      ctx.shadowColor = settings.color;
      ctx.shadowBlur = segmentWidth * 0.5 * lit;
      ctx.fill();
      ctx.shadowBlur = 0;
    }
  }
  ctx.globalAlpha = 1;

  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.font = '800 ' + unit * 0.14 + 'px ' + FONT_FAMILY;
  ctx.fillText(state.percent, left, top - unit * 0.1);

  if (state.label) {
    const fit = fitText(ctx, state.label, unit * 0.04, 600, rowWidth * 0.5);
    ctx.textAlign = 'right';
    ctx.globalAlpha = 0.8;
    ctx.font = '600 ' + fit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(state.label, left + rowWidth, top - unit * 0.07);
    ctx.globalAlpha = 1;
  }
}

const PROGRESS_STYLES = {
  bar: { label: 'Bar', draw: drawProgressBar },
  ring: { label: 'Ring', draw: drawProgressRing },
  segments: { label: 'Segments', draw: drawProgressSegments },
};

const progressStyleOptions = Object.entries(PROGRESS_STYLES).map(([id, style]) => [id, style.label]);

function drawProgress(ctx, width, height, time, duration) {
  const unit = Math.min(width, height);
  const style = PROGRESS_STYLES[settings.style] || PROGRESS_STYLES.bar;
  const amountIn = animationIn(time, 0);

  ctx.save();
  ctx.direction = 'ltr';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  drawWithAlpha(ctx, amountIn * (1 - animationOut(time, duration, 0)), () => {
    ctx.translate(0, (1 - amountIn) * unit * 0.05);
    style.draw(ctx, width, height, unit, getProgressState(time, duration));
  });
  ctx.restore();
}


const MINI_MODES = [
  ['number', 'Count to a number'],
  ['time', 'Count in time units'],
];

const MINI_TIME_UNITS = {
  seconds: ['second', 'seconds', 60],
  minutes: ['minute', 'minutes', 60],
  hours: ['hour', 'hours', 12],
  days: ['day', 'days', 7],
  weeks: ['week', 'weeks', 4],
  months: ['month', 'months', 12],
  years: ['year', 'years', 10],
};

const miniTimeUnitOptions = Object.entries(MINI_TIME_UNITS).map(([id, names]) => [
  id,
  names[1].charAt(0).toUpperCase() + names[1].slice(1),
]);

function getMiniCounterState(time, duration) {
  const isTime = settings.mode === 'time';
  const start = num(settings.start, 0);
  const end = num(settings.end, 0);
  const direction = end >= start ? 1 : -1;
  const amount = motionProgress(time, duration);
  const value = start + (end - start) * amount;
  const range = computeTiming(duration);
  const realWindow = Math.max(0.05, (range.mEnd - range.mStart) * (settings.duration / duration));
  const isFast = Math.abs(end - start) / (realWindow * FPS) > 0.3;
  const unitInfo = MINI_TIME_UNITS[settings.timeUnit] || MINI_TIME_UNITS.seconds;
  const prefix = isTime ? '' : settings.prefix || '';
  const suffix = isTime ? '' : settings.suffix || '';
  const format = (number) => fmtNumber(number, 0, 'comma');
  const widest = [format(start), format(end)].reduce((a, b) => (b.length > a.length ? b : a));
  const peak = Math.max(Math.abs(start), Math.abs(end));

  return {
    time,
    value,
    fill: direction > 0 ? amount : 1 - amount,
    tick: isFast ? 1 : (((direction * value + 0.5) % 1) + 1) % 1,
    digits: String(Math.round(peak)).length,
    cycle: unitInfo[2],
    text: prefix + format(value) + suffix,
    finalText: prefix + widest + suffix,
    label: isTime ? unitInfo[Math.round(value) === 1 ? 0 : 1] : (settings.label || '').trim(),
  };
}

function getMiniPlacement(width, unit, boxWidth) {
  const margin = unit * 0.06;
  return { left: width - margin - boxWidth, top: margin };
}

function measureTabularWidth(ctx, text, size, weight) {
  ctx.font = weight + ' ' + size + 'px ' + FONT_FAMILY;
  const digitWidth = ctx.measureText('0').width;
  return [...text].reduce((total, char) => total + (/\d/.test(char) ? digitWidth : ctx.measureText(char).width), 0);
}

function drawMiniLabel(ctx, text, fit, x, y, color, alpha, align) {
  if (!text) return;
  drawWithAlpha(ctx, alpha, () => {
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.font = '600 ' + fit.size + 'px ' + FONT_FAMILY;
    ctx.fillText(text, x, y);
  });
}

function drawMiniPopNumber(ctx, state, x, y, size, weight, maxWidth) {
  const pop = easeOut(progress(state.tick, 0, 0.3));
  const scale = 0.9 + 0.1 * pop;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  drawTabularNumber(ctx, state.text, state.finalText, 0, 0, size, weight, maxWidth);
  ctx.restore();
}

function drawMiniNumberPill(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const pillHeight = unit * 0.1;
  const padding = pillHeight * 0.4;
  const numberSize = pillHeight * 0.5;
  const numberWidth = measureTabularWidth(ctx, state.finalText, numberSize, 800);
  const labelFit = fitText(ctx, state.label, pillHeight * 0.3, 600, unit * 0.5);
  const labelSpace = state.label ? labelFit.width + padding * 0.7 : 0;
  const pillWidth = padding * 2 + labelSpace + numberWidth;
  const place = getMiniPlacement(width, unit, pillWidth);
  const centerY = place.top + pillHeight / 2;

  drawGlassPanel(ctx, place.left, place.top, pillWidth, pillHeight, pillHeight / 2);
  drawMiniLabel(ctx, state.label, labelFit, place.left + padding, centerY, textColor, 0.75, 'left');

  ctx.fillStyle = settings.color;
  drawTabularNumber(ctx, state.text, state.finalText, place.left + padding + labelSpace + numberWidth / 2, centerY + numberSize * 0.03, numberSize, 800, Infinity);
}

function drawMiniNumberOdometer(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const isLight = luminance(settings.bg) > 0.5;
  const cellHeight = unit * 0.12;
  const cellWidth = cellHeight * 0.68;
  const gap = cellWidth * 0.12;
  const rowWidth = state.digits * cellWidth + (state.digits - 1) * gap;
  const labelFit = fitText(ctx, state.label, cellHeight * 0.26, 600, Math.max(rowWidth, unit * 0.3));
  const labelRow = state.label ? labelFit.size * 1.8 : 0;
  const boxWidth = Math.max(rowWidth, labelFit.width);
  const place = getMiniPlacement(width, unit, boxWidth);
  const rowLeft = place.left + (boxWidth - rowWidth) / 2;
  const value = Math.max(0, state.value);

  for (let i = 0; i < state.digits; i++) {
    const scaled = value / Math.pow(10, state.digits - 1 - i);
    const whole = Math.floor(scaled);
    const roll = easeInOut(clamp01((scaled - whole - 0.85) / 0.15));
    const x = rowLeft + i * (cellWidth + gap);
    const centerX = x + cellWidth / 2;
    const centerY = place.top + cellHeight / 2;

    ctx.save();
    roundedRectPath(ctx, x, place.top, cellWidth, cellHeight, cellWidth * 0.18);
    ctx.fillStyle = isLight ? '#111' : 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    ctx.clip();

    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.font = '800 ' + cellHeight * 0.74 + 'px ' + FONT_FAMILY;
    ctx.fillText(String(whole % 10), centerX, centerY - roll * cellHeight);
    ctx.fillText(String((whole + 1) % 10), centerX, centerY + (1 - roll) * cellHeight);

    ctx.fillStyle = settings.color;
    const barHeight = Math.max(2, cellHeight * 0.04);
    ctx.fillRect(x, place.top + cellHeight - barHeight, cellWidth, barHeight);
    ctx.restore();
  }

  drawMiniLabel(ctx, state.label, labelFit, place.left + boxWidth / 2, place.top + cellHeight + labelRow * 0.55, textColor, 0.75, 'center');
}

function drawMiniNumberBadge(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const diameter = unit * 0.2;
  const labelFit = fitText(ctx, state.label, diameter * 0.17, 600, unit * 0.4);
  const labelRow = state.label ? labelFit.size * 2 : 0;
  const boxWidth = Math.max(diameter, labelFit.width);
  const place = getMiniPlacement(width, unit, boxWidth);
  const centerX = place.left + boxWidth / 2;
  const centerY = place.top + diameter / 2;
  const pulse = easeOut((state.time * 1.2) % 1);

  drawWithAlpha(ctx, (1 - pulse) * 0.6, () => {
    ctx.strokeStyle = settings.color;
    ctx.lineWidth = Math.max(1.5, diameter * 0.03);
    ctx.beginPath();
    ctx.arc(centerX, centerY, (diameter / 2) * (1 + 0.35 * pulse), 0, Math.PI * 2);
    ctx.stroke();
  });

  ctx.beginPath();
  ctx.arc(centerX, centerY, diameter / 2, 0, Math.PI * 2);
  ctx.fillStyle = settings.color;
  ctx.fill();

  ctx.fillStyle = contrastColor(settings.color);
  drawTabularNumber(ctx, state.text, state.finalText, centerX, centerY + diameter * 0.02, diameter * 0.38, 800, diameter * 0.78);

  drawMiniLabel(ctx, state.label, labelFit, centerX, place.top + diameter + labelRow * 0.55, textColor, 0.8, 'center');
}

function drawMiniNumberHud(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const numberSize = unit * 0.085;
  const padding = numberSize * 0.5;
  const numberWidth = measureTabularWidth(ctx, state.finalText, numberSize, 700);
  const labelFit = fitText(ctx, state.label, numberSize * 0.34, 600, unit * 0.4);
  const dotRadius = labelFit.size * 0.28;
  const labelWidth = state.label ? labelFit.width + dotRadius * 2 + labelFit.size * 0.4 : 0;
  const labelRow = state.label ? labelFit.size * 1.7 : 0;
  const boxWidth = Math.max(numberWidth, labelWidth) + padding * 2;
  const boxHeight = padding * 2 + labelRow + numberSize * 1.1;
  const place = getMiniPlacement(width, unit, boxWidth);
  const right = place.left + boxWidth;
  const bottom = place.top + boxHeight;
  const arm = Math.min(boxWidth, boxHeight) * 0.28;

  ctx.strokeStyle = settings.color;
  ctx.lineWidth = Math.max(2, numberSize * 0.07);
  ctx.lineCap = 'square';
  [
    [place.left, place.top, 1, 1],
    [right, place.top, -1, 1],
    [place.left, bottom, 1, -1],
    [right, bottom, -1, -1],
  ].forEach(([x, y, dx, dy]) => {
    ctx.beginPath();
    ctx.moveTo(x + dx * arm, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + dy * arm);
    ctx.stroke();
  });

  if (state.label) {
    const rowY = place.top + padding + labelRow / 2;
    const dotX = place.left + padding + dotRadius;
    drawWithAlpha(ctx, state.time % 1 < 0.5 ? 1 : 0.2, () => {
      ctx.beginPath();
      ctx.arc(dotX, rowY, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = settings.color;
      ctx.fill();
    });
    drawMiniLabel(ctx, state.label, labelFit, dotX + dotRadius + labelFit.size * 0.4, rowY, settings.color, 1, 'left');
  }

  ctx.fillStyle = textColor;
  drawTabularNumber(ctx, state.text, state.finalText, place.left + boxWidth / 2, place.top + padding + labelRow + numberSize * 0.55, numberSize, 700, Infinity);
}

function drawMiniNumberStack(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const numberSize = unit * 0.11;
  const barWidth = Math.max(4, numberSize * 0.1);
  const gap = numberSize * 0.3;
  const numberWidth = measureTabularWidth(ctx, state.finalText, numberSize, 800);
  const labelFit = fitText(ctx, state.label, numberSize * 0.3, 600, Math.max(numberWidth, unit * 0.3));
  const textWidth = Math.max(numberWidth, labelFit.width);
  const blockHeight = numberSize * 1.15 + (state.label ? labelFit.size * 1.5 : 0);
  const place = getMiniPlacement(width, unit, barWidth + gap + textWidth);
  const textLeft = place.left + barWidth + gap;
  const barAmount = easeOut(progress(state.time, 0, 0.6));

  ctx.fillStyle = settings.color;
  ctx.fillRect(place.left, place.top + blockHeight * (1 - barAmount) / 2, barWidth, blockHeight * barAmount);

  ctx.fillStyle = textColor;
  drawTabularNumber(ctx, state.text, state.finalText, textLeft + numberWidth / 2, place.top + numberSize * 0.55, numberSize, 800, Infinity);
  drawMiniLabel(ctx, state.label, labelFit, textLeft, place.top + numberSize * 1.15 + labelFit.size * 0.6, textColor, 0.75, 'left');
}

function drawMiniSolidBox(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.color);
  const numberSize = unit * 0.1;
  const padding = numberSize * 0.45;
  const numberWidth = measureTabularWidth(ctx, state.finalText, numberSize, 800);
  const labelFit = fitText(ctx, state.label, numberSize * 0.32, 600, Math.max(numberWidth, unit * 0.3));
  const labelRow = state.label ? labelFit.size * 1.6 : 0;
  const boxWidth = Math.max(numberWidth, labelFit.width) + padding * 2;
  const boxHeight = padding * 2 + numberSize * 1.1 + labelRow;
  const place = getMiniPlacement(width, unit, boxWidth);
  const centerX = place.left + boxWidth / 2;

  roundedRectPath(ctx, place.left, place.top, boxWidth, boxHeight, padding * 0.6);
  ctx.fillStyle = settings.color;
  ctx.fill();

  ctx.fillStyle = textColor;
  drawTabularNumber(ctx, state.text, state.finalText, centerX, place.top + padding + numberSize * 0.55, numberSize, 800, Infinity);
  drawMiniLabel(ctx, state.label, labelFit, centerX, place.top + padding + numberSize * 1.1 + labelRow * 0.5, textColor, 0.8, 'center');
}

const MINI_NUMBER_STYLES = {
  solid: { label: 'Solid box', draw: drawMiniSolidBox },
  pill: { label: 'Glass pill', draw: drawMiniNumberPill },
  odometer: { label: 'Rolling odometer', draw: drawMiniNumberOdometer },
  badge: { label: 'Pulse badge', draw: drawMiniNumberBadge },
  hud: { label: 'Camera HUD', draw: drawMiniNumberHud },
  stack: { label: 'Side bar stack', draw: drawMiniNumberStack },
};

const miniNumberStyleOptions = Object.entries(MINI_NUMBER_STYLES).map(([id, style]) => [id, style.label]);

function drawMiniTimeFlip(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const isLight = luminance(settings.bg) > 0.5;
  const cardHeight = unit * 0.12;
  const cardWidth = cardHeight * 0.68;
  const separatorWidth = cardWidth * 0.4;
  const gap = cardWidth * 0.12;
  const labelSize = cardHeight * 0.2;
  const labelRow = labelSize * 2.2;
  const fontSize = cardHeight * 0.7;
  const cellWidth = (char) => (/\d/.test(char) ? cardWidth : separatorWidth);
  const rowWidth = (text) => [...text].reduce((total, char) => total + cellWidth(char) + gap, -gap);
  const boxWidth = Math.max(rowWidth(state.finalText), unit * 0.24);
  const place = getMiniPlacement(width, unit, boxWidth);
  const centerY = place.top + cardHeight / 2;
  const squash = 0.65 + 0.35 * easeOut(progress(state.tick, 0, 0.3));
  let x = place.left + (boxWidth - rowWidth(state.text)) / 2;

  ctx.font = '800 ' + fontSize + 'px ' + FONT_FAMILY;
  ctx.textAlign = 'center';

  [...state.text].forEach((char) => {
    const cellW = cellWidth(char);
    const centerX = x + cellW / 2;

    if (/\d/.test(char)) {
      ctx.save();
      ctx.translate(centerX, centerY);
      ctx.scale(1, squash);
      ctx.translate(-centerX, -centerY);
      roundedRectPath(ctx, x, place.top, cellW, cardHeight, cellW * 0.16);
      ctx.fillStyle = isLight ? '#111' : 'rgba(255, 255, 255, 0.14)';
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(char, centerX, centerY + fontSize * 0.03);
      ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.3)' : 'rgba(0, 0, 0, 0.5)';
      ctx.fillRect(x, centerY - 1, cellW, Math.max(2, cardHeight * 0.02));
      ctx.restore();
    } else {
      ctx.fillStyle = textColor;
      ctx.fillText(char, centerX, centerY);
    }

    x += cellW + gap;
  });

  drawSpacedLabel(ctx, state.label, place.left + boxWidth / 2, place.top + cardHeight + labelRow * 0.55, labelSize, settings.color, 1, boxWidth);
}

function drawMiniTimeRing(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const diameter = unit * 0.22;
  const thickness = diameter * 0.09;
  const radius = (diameter - thickness) / 2;
  const labelSize = diameter * 0.14;
  const labelRow = diameter * 0.26;
  const boxWidth = Math.max(diameter, unit * 0.24);
  const place = getMiniPlacement(width, unit, boxWidth);
  const centerX = place.left + boxWidth / 2;
  const centerY = place.top + diameter / 2;
  const startAngle = -Math.PI / 2;

  ctx.lineCap = 'round';
  ctx.lineWidth = thickness;
  ctx.strokeStyle = textColor;
  ctx.globalAlpha = 0.12;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  if (state.fill > 0.002) {
    ctx.strokeStyle = settings.color;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, startAngle, startAngle + Math.PI * 2 * state.fill);
    ctx.stroke();
  }

  ctx.fillStyle = textColor;
  drawMiniPopNumber(ctx, state, centerX, centerY, radius * 0.8, 800, radius * 1.5);

  drawSpacedLabel(ctx, state.label, centerX, place.top + diameter + labelRow * 0.6, labelSize, settings.color, 1, boxWidth);
}

function drawMiniTimeClock(ctx, width, height, unit, state) {
  const textColor = contrastColor(settings.bg);
  const faceDiameter = unit * 0.15;
  const numberSize = faceDiameter * 0.55;
  const gap = faceDiameter * 0.22;
  const numberWidth = measureTabularWidth(ctx, state.finalText, numberSize, 800);
  const labelFit = fitText(ctx, state.label, numberSize * 0.4, 600, unit * 0.3);
  const textWidth = Math.max(numberWidth, labelFit.width);
  const place = getMiniPlacement(width, unit, faceDiameter + gap + textWidth);
  const faceX = place.left + faceDiameter / 2;
  const faceY = place.top + faceDiameter / 2;
  const lineWidth = Math.max(2, faceDiameter * 0.05);
  const radius = faceDiameter / 2 - lineWidth / 2;
  const textLeft = place.left + faceDiameter + gap;
  const handAngle = (state.value % state.cycle) / state.cycle * Math.PI * 2 - Math.PI / 2;

  ctx.strokeStyle = textColor;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.arc(faceX, faceY, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = Math.max(1, faceDiameter * 0.02);
  ctx.globalAlpha = 0.6;
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const inner = radius * (i % 3 === 0 ? 0.72 : 0.82);
    ctx.beginPath();
    ctx.moveTo(faceX + Math.cos(angle) * inner, faceY + Math.sin(angle) * inner);
    ctx.lineTo(faceX + Math.cos(angle) * radius * 0.92, faceY + Math.sin(angle) * radius * 0.92);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  ctx.strokeStyle = settings.color;
  ctx.lineWidth = faceDiameter * 0.045;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(faceX, faceY);
  ctx.lineTo(faceX + Math.cos(handAngle) * radius * 0.7, faceY + Math.sin(handAngle) * radius * 0.7);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(faceX, faceY, faceDiameter * 0.04, 0, Math.PI * 2);
  ctx.fillStyle = settings.color;
  ctx.fill();

  ctx.fillStyle = textColor;
  drawTabularNumber(ctx, state.text, state.finalText, textLeft + numberWidth / 2, faceY - numberSize * 0.2, numberSize, 800, Infinity);
  drawMiniLabel(ctx, state.label, labelFit, textLeft, faceY + numberSize * 0.55, settings.color, 1, 'left');
}

function drawMiniTimeLed(ctx, width, height, unit, state) {
  const isLight = luminance(settings.bg) > 0.5;
  const numberSize = unit * 0.1;
  const padding = numberSize * 0.45;
  const numberWidth = measureTabularWidth(ctx, state.finalText, numberSize, 700);
  const boxWidth = Math.max(numberWidth + padding * 2, unit * 0.26);
  const boxHeight = padding * 2 + numberSize * 1.1 + numberSize * 0.5;
  const place = getMiniPlacement(width, unit, boxWidth);
  const centerX = place.left + boxWidth / 2;
  const scanStep = Math.max(3, numberSize * 0.12);

  ctx.save();
  roundedRectPath(ctx, place.left, place.top, boxWidth, boxHeight, padding * 0.5);
  ctx.fillStyle = isLight ? '#0b0f14' : 'rgba(0, 0, 0, 0.45)';
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
  for (let y = place.top; y < place.top + boxHeight; y += scanStep) {
    ctx.fillRect(place.left, y, boxWidth, 1);
  }
  ctx.restore();

  roundedRectPath(ctx, place.left, place.top, boxWidth, boxHeight, padding * 0.5);
  ctx.strokeStyle = settings.color;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = Math.max(1, numberSize * 0.03);
  ctx.stroke();
  ctx.globalAlpha = 1;

  ctx.save();
  ctx.shadowColor = settings.color;
  ctx.shadowBlur = numberSize * 0.35;
  ctx.fillStyle = settings.color;
  drawTabularNumber(ctx, state.text, state.finalText, centerX, place.top + padding + numberSize * 0.55, numberSize, 700, Infinity);
  ctx.restore();

  drawSpacedLabel(ctx, state.label, centerX, place.top + boxHeight - padding - numberSize * 0.1, numberSize * 0.22, settings.color, 0.85, boxWidth - padding);
}

function drawMiniTimeTag(ctx, width, height, unit, state) {
  const onAccent = contrastColor(settings.color);
  const numberSize = unit * 0.11;
  const padding = numberSize * 0.4;
  const dividerGap = padding * 0.8;
  const numberWidth = measureTabularWidth(ctx, state.finalText, numberSize, 800);
  const labelText = state.label.toUpperCase();
  const labelFit = fitText(ctx, labelText, numberSize * 0.3, 600, unit * 0.3);
  const tagHeight = numberSize * 1.5;
  const tagWidth = padding + numberWidth + dividerGap * 2 + labelFit.width + padding;
  const place = getMiniPlacement(width, unit, tagWidth);
  const centerY = place.top + tagHeight / 2;
  const dividerX = place.left + padding + numberWidth + dividerGap;

  roundedRectPath(ctx, place.left, place.top, tagWidth, tagHeight, tagHeight * 0.28);
  ctx.fillStyle = settings.color;
  ctx.fill();

  ctx.fillStyle = onAccent;
  drawMiniPopNumber(ctx, state, place.left + padding + numberWidth / 2, centerY + numberSize * 0.03, numberSize, 800, Infinity);

  drawWithAlpha(ctx, 0.5, () => {
    ctx.fillRect(dividerX, place.top + tagHeight * 0.25, Math.max(2, numberSize * 0.04), tagHeight * 0.5);
  });

  drawMiniLabel(ctx, labelText, labelFit, dividerX + dividerGap, centerY, onAccent, 1, 'left');
}

const MINI_TIME_STYLES = {
  solid: { label: 'Solid box', draw: drawMiniSolidBox },
  flip: { label: 'Flip cards', draw: drawMiniTimeFlip },
  ring: { label: 'Progress ring', draw: drawMiniTimeRing },
  clock: { label: 'Analog clock', draw: drawMiniTimeClock },
  led: { label: 'LED panel', draw: drawMiniTimeLed },
  tag: { label: 'Color tag', draw: drawMiniTimeTag },
};

const miniTimeStyleOptions = Object.entries(MINI_TIME_STYLES).map(([id, style]) => [id, style.label]);

function drawMiniCounter(ctx, width, height, time, duration) {
  const unit = Math.min(width, height);
  const isTime = settings.mode === 'time';
  const styles = isTime ? MINI_TIME_STYLES : MINI_NUMBER_STYLES;
  const style = styles[isTime ? settings.timeStyle : settings.numberStyle] || Object.values(styles)[0];
  const amountIn = animationIn(time, 0);

  ctx.save();
  ctx.direction = 'ltr';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  drawWithAlpha(ctx, amountIn * (1 - animationOut(time, duration, 0)), () => {
    ctx.translate(0, (1 - amountIn) * unit * 0.04);
    style.draw(ctx, width, height, unit, getMiniCounterState(time, duration));
  });
  ctx.restore();
}


const TOOLS = [
  {
    id: 'outline',
    name: 'Outline line',
    icon: 'fa-solid fa-vector-square',
    category: 'Lines & frames',
    desc: 'Animated lines and frames in 5 different styles.',
    goal: 'Draw a line or frame',
    keywords: ['line', 'lines', 'frame', 'border', 'outline', 'underline', 'stroke', 'تحديد', 'اطار', 'إطار', 'خط', 'حدود'],
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'full', options: outlineStyleOptions },
      { key: 'thickness', label: 'Thickness', type: 'number', default: 4 },
      { key: 'cap', label: 'Line ends', type: 'select', default: 'butt', options: [['butt', 'Flat'], ['round', 'Round'], ['square', 'Square']], advanced: true, group: 'Tool options' },
    ],
    draw: drawOutline,
    timing: 'outline',
  },
  {
    id: 'person',
    name: 'Introduce person',
    icon: 'fa-solid fa-user-tag',
    category: 'Titles & people',
    desc: 'Name and profession titles in 5 different styles.',
    goal: 'Introduce someone',
    keywords: ['person', 'people', 'name', 'introduce', 'intro', 'lower third', 'guest', 'speaker', 'host', 'interview', 'profession', 'job', 'who is', 'شخص', 'اسم', 'تعريف', 'ضيف', 'متحدث', 'مقدم', 'مقابلة', 'وظيفة', 'تقديم'],
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'classic', options: personStyleOptions },
      { key: 'name', label: 'Name', type: 'text', default: 'John Carter' },
      { key: 'profession', label: 'Profession / who they are', type: 'text', default: 'Creative Director' },
    ],
    draw: drawPerson,
    timing: 'edges',
    overlay: true,
    isRtl: () => containsArabic((settings.name || '') + (settings.profession || '')),
    usesImage: () => settings.style === 'card',
    fileName: () => settings.name,
  },
  {
    id: 'countdown',
    name: 'Countdown',
    icon: 'fa-solid fa-hourglass-half',
    category: 'Timers',
    desc: 'Countdown numbers in 6 classic, modern and creative styles.',
    goal: 'Count down to something',
    keywords: ['countdown', 'count down', 'timer', 'launch', '3 2 1', 'get ready', 'عد تنازلي', 'تنازلي', 'مؤقت', 'انطلاق', 'بداية'],
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'ring', options: countdownStyleOptions },
      { key: 'from', label: 'Count from', type: 'number', default: 5 },
      { key: 'label', label: 'Text under the number (optional)', type: 'text', default: '' },
      { key: 'endAt', label: 'Count down to', type: 'number', default: 1, hint: 'The last number shown. Use 0 to finish on 0.', advanced: true, group: 'Tool options' },
    ],
    draw: drawCountdown,
    timing: 'countdown',
    overlay: true,
    fileName: () => 'countdown-' + settings.from,
  },
  {
    id: 'title',
    name: 'Animated title',
    icon: 'fa-solid fa-heading',
    category: 'Titles & people',
    desc: 'A headline that animates in with word pop, typewriter, mask or glitch.',
    goal: 'Show a big title',
    keywords: ['title', 'headline', 'heading', 'text', 'opening', 'caption', 'words', 'video name', 'عنوان', 'نص', 'كتابة', 'مقدمة'],
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'words', options: titleStyleOptions },
      { key: 'text', label: 'Title', type: 'text', default: 'Your Title Here' },
      { key: 'subtitle', label: 'Subtitle (optional)', type: 'text', default: '' },
    ],
    draw: drawTitle,
    timing: 'edges',
    overlay: true,
    fileName: () => settings.text,
  },
  {
    id: 'quote',
    name: 'Quote card',
    icon: 'fa-solid fa-quote-left',
    category: 'Titles & people',
    desc: 'A quote with its author in three layouts.',
    goal: 'Share a quote',
    keywords: ['quote', 'saying', 'wisdom', 'citation', 'motivation', 'inspiration', 'اقتباس', 'حكمة', 'مقولة', 'قول'],
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'centered', options: quoteStyleOptions },
      { key: 'quote', label: 'Quote', type: 'text', default: 'The best way to predict the future is to create it.' },
      { key: 'author', label: 'Author', type: 'text', default: 'Peter Drucker' },
    ],
    draw: drawQuote,
    timing: 'edges',
    overlay: true,
    usesImage: () => settings.style === 'card' && Boolean((settings.author || '').trim()),
    fileName: () => 'quote',
  },
  {
    id: 'counter',
    name: 'Number counter',
    icon: 'fa-solid fa-arrow-up-1-9',
    category: 'Numbers & data',
    desc: 'A number that counts up to a target value.',
    goal: 'Show a growing number',
    keywords: ['counter', 'number', 'count up', 'stats', 'statistics', 'followers', 'views', 'sales', 'revenue', 'milestone', 'growth', 'عداد', 'رقم', 'أرقام', 'احصائية', 'متابعين', 'مشاهدات', 'مبيعات'],
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'big', options: counterStyleOptions },
      { key: 'target', label: 'Count up to', type: 'number', default: 1250000 },
      { key: 'prefix', label: 'Before the number (e.g. $)', type: 'text', default: '' },
      { key: 'suffix', label: 'After the number (e.g. +, %, K)', type: 'text', default: '' },
      { key: 'label', label: 'Label (optional)', type: 'text', default: 'Subscribers' },
      { key: 'startAt', label: 'Start from', type: 'number', default: 0, advanced: true, group: 'Tool options' },
      { key: 'decimals', label: 'Decimal places', type: 'number', default: 0, advanced: true, group: 'Tool options' },
      { key: 'separator', label: 'Thousands separator', type: 'select', default: 'comma', options: [['comma', '1,000,000'], ['none', '1000000'], ['space', '1 000 000'], ['dot', '1.000.000']], advanced: true, group: 'Tool options' },
    ],
    draw: drawCounter,
    timing: 'motion',
    overlay: true,
    usesImage: () => settings.style === 'card',
    fileName: () => 'counter',
  },
  {
    id: 'progress',
    name: 'Progress bar',
    icon: 'fa-solid fa-bars-progress',
    category: 'Numbers & data',
    desc: 'A loading bar, ring or segments that fill over the duration.',
    goal: 'Show loading or progress',
    keywords: ['progress', 'loading', 'bar', 'percent', 'percentage', 'download', 'status', 'تحميل', 'تقدم', 'نسبة', 'شريط'],
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'bar', options: progressStyleOptions },
      { key: 'to', label: 'Fill up to (%)', type: 'number', default: 100 },
      { key: 'label', label: 'Label (optional)', type: 'text', default: 'Loading' },
      { key: 'startAt', label: 'Start from (%)', type: 'number', default: 0, advanced: true, group: 'Tool options' },
      { key: 'decimals', label: 'Decimal places', type: 'number', default: 0, advanced: true, group: 'Tool options' },
      { key: 'sign', label: 'Show the % sign', type: 'select', default: 'on', options: [['on', 'Yes'], ['off', 'No']], advanced: true, group: 'Tool options' },
    ],
    draw: drawProgress,
    timing: 'motion',
    overlay: true,
    isRtl: () => containsArabic(settings.label || ''),
    fileName: () => 'progress',
  },
  {
    id: 'minicounter',
    name: 'Mini counter',
    icon: 'fa-solid fa-stopwatch',
    category: 'Numbers & data',
    desc: 'A small corner counter for videos and effects, counting to a number or in seconds, days, years and more.',
    goal: 'Add a small timer or counter',
    keywords: ['small counter', 'mini', 'corner', 'stopwatch', 'seconds', 'minutes', 'hours', 'days', 'weeks', 'months', 'years', 'time', 'elapsed', 'overlay', 'effect', 'عداد صغير', 'ثواني', 'دقائق', 'ساعات', 'أيام', 'سنوات', 'وقت'],
    fields: [
      { key: 'mode', label: 'Type', type: 'select', default: 'number', options: MINI_MODES },
      { key: 'numberStyle', label: 'Style', type: 'select', default: 'pill', options: miniNumberStyleOptions, showWhen: { mode: 'number' } },
      { key: 'timeStyle', label: 'Style', type: 'select', default: 'flip', options: miniTimeStyleOptions, showWhen: { mode: 'time' } },
      { key: 'timeUnit', label: 'Time unit', type: 'select', default: 'seconds', options: miniTimeUnitOptions, showWhen: { mode: 'time' } },
      { key: 'start', label: 'Start at', type: 'number', default: 0 },
      { key: 'end', label: 'End at', type: 'number', default: 60 },
      { key: 'prefix', label: 'Before the number (e.g. $)', type: 'text', default: '', showWhen: { mode: 'number' } },
      { key: 'suffix', label: 'After the number (e.g. +, %, K)', type: 'text', default: '', showWhen: { mode: 'number' } },
      { key: 'label', label: 'Label (optional)', type: 'text', default: 'Views', showWhen: { mode: 'number' } },
    ],
    draw: drawMiniCounter,
    timing: 'motion',
    overlay: true,
    fileName: () => 'mini-counter',
  },
  {
    id: 'subscribe',
    name: 'Subscribe button',
    icon: 'fa-regular fa-bell',
    category: 'Social',
    desc: 'An animated subscribe click with a ringing bell.',
    goal: 'Ask people to subscribe',
    keywords: ['subscribe', 'bell', 'youtube', 'channel', 'follow', 'notification', 'social', 'اشتراك', 'اشترك', 'جرس', 'قناة', 'يوتيوب', 'متابعة'],
    fields: [
      { key: 'style', label: 'Style', type: 'select', default: 'card', options: subscribeStyleOptions },
      { key: 'name', label: 'Channel name or handle', type: 'text', default: '@yourchannel' },
      { key: 'button', label: 'Button text', type: 'text', default: 'SUBSCRIBE' },
      { key: 'doneText', label: 'Text after the click', type: 'text', default: 'SUBSCRIBED' },
      { key: 'clickAt', label: 'Click happens at (sec)', type: 'number', default: 0, hint: '0 = automatic.', advanced: true, group: 'Tool options' },
    ],
    draw: drawSubscribe,
    timing: 'edges',
    overlay: true,
    usesImage: () => settings.style === 'card',
    fileName: () => 'subscribe',
  },
];

const OVERLAY_POSITIONS = [
  ['auto', 'Default'],
  ['top-left', 'Top left'],
  ['top-center', 'Top center'],
  ['top-right', 'Top right'],
  ['middle-left', 'Middle left'],
  ['center', 'Center'],
  ['middle-right', 'Middle right'],
  ['bottom-left', 'Bottom left'],
  ['bottom-center', 'Bottom center'],
  ['bottom-right', 'Bottom right'],
];

const OVERLAY_FIELDS = [
  { key: 'position', label: 'Position', type: 'select', default: 'auto', options: OVERLAY_POSITIONS },
  { key: 'size', label: 'Size (100% = biggest that fits, you can go higher)', type: 'percent', min: 1, max: 400, default: 100 },
];

// Advanced settings shown for every tool, depending on how the tool animates:
// outline = a line that draws itself, countdown = timed steps,
// edges = fades in and out, motion = fades in, counts/fills, fades out.
function buildAdvancedFields(tool) {
  const kind = tool.timing || 'edges';
  const fields = [];
  const add = (group, field) => fields.push(Object.assign({ advanced: true, group }, field));

  add('Timing', { key: 'delay', label: 'Start delay (sec)', type: 'number', default: 0, hint: 'Nothing shows until this time. The animation then plays in the time that is left.' });

  if (kind === 'edges' || kind === 'motion') {
    add('Timing', { key: 'intro', label: 'Intro length (sec)', type: 'number', default: 0.6, hint: 'How long it takes to appear.' });
    add('Timing', { key: 'outro', label: 'Outro length (sec)', type: 'number', default: 0.6, hint: 'How long it takes to disappear.' });
    add('Timing', { key: 'tail', label: 'Empty time at the end (sec)', type: 'number', default: 0.3, hint: 'Time after the outro with nothing on screen.' });
    add('Timing', { key: 'stagger', label: 'Stagger between parts', type: 'number', default: 1, hint: '1 = normal, 0 = everything at once, 2 = twice as spread out.' });
  }

  if (kind === 'motion') {
    add('Motion', { key: 'motionStart', label: 'Motion starts', type: 'select', default: 'after', options: [['after', 'When the intro has finished (recommended)'], ['with', 'Right away, during the intro']] });
    add('Motion', { key: 'holdStart', label: 'Extra wait before the motion (sec)', type: 'number', default: 0 });
    add('Motion', { key: 'holdEnd', label: 'Hold the final value (sec)', type: 'number', default: 0, hint: 'How long it stays finished before the outro.' });
    add('Motion', { key: 'motionEase', label: 'Easing', type: 'select', default: 'fill', options: EASE_OPTIONS });
  }

  if (kind === 'countdown') {
    add('Motion', { key: 'holdStart', label: 'Wait before the first number (sec)', type: 'number', default: 0 });
    add('Motion', { key: 'holdEnd', label: 'Hold the last number (sec)', type: 'number', default: 0 });
  }

  if (kind === 'outline') {
    add('Motion', { key: 'holdStart', label: 'Wait before drawing (sec)', type: 'number', default: 0 });
    add('Motion', { key: 'holdEnd', label: 'Hold the finished line (sec)', type: 'number', default: 0 });
    add('Motion', { key: 'motionEase', label: 'Easing', type: 'select', default: 'linear', options: EASE_OPTIONS });
  }

  add('Fit to duration', { key: 'fit', label: 'Auto-fit short durations', type: 'select', default: 'on', options: [['on', 'On (recommended)'], ['off', 'Off']], hint: 'When the duration is shorter than the fit length, the whole animation is sped up so every part still fits.' });
  add('Fit to duration', { key: 'ref', label: 'Fit length (sec)', type: 'number', default: REFERENCE_DURATION });

  add('Transform', { key: 'opacity', label: 'Opacity (%)', type: 'number', default: 100 });
  add('Transform', { key: 'rotate', label: 'Rotation (degrees)', type: 'number', default: 0 });
  add('Transform', { key: 'offsetX', label: 'Nudge left / right (%)', type: 'number', default: 0 });
  add('Transform', { key: 'offsetY', label: 'Nudge up / down (%)', type: 'number', default: 0 });
  add('Transform', { key: 'flip', label: 'Mirror horizontally', type: 'select', default: 'off', options: [['off', 'No'], ['on', 'Yes']] });

  return fields;
}

TOOLS.forEach((tool) => {
  if (tool.overlay) tool.fields = tool.fields.concat(OVERLAY_FIELDS);
  tool.fields = tool.fields.concat(buildAdvancedFields(tool));
});

function getToolsByCategory() {
  const query = dom.search.value.trim().toLowerCase();
  const groups = {};

  TOOLS
    .filter((tool) => (tool.name + ' ' + tool.desc + ' ' + tool.category).toLowerCase().includes(query))
    .forEach((tool) => {
      (groups[tool.category] = groups[tool.category] || []).push(tool);
    });

  return groups;
}

function renderMenu() {
  const groups = getToolsByCategory();
  const categories = Object.keys(groups);

  dom.nav.innerHTML = categories.map((category) => `
    <div class="nav-category">${escapeHtml(category)}</div>
    ${groups[category].map(renderNavItem).join('')}
  `).join('') || '<div class="no-results">No tools match your search.</div>';

  dom.cards.innerHTML = categories.map((category) => `
    <div class="category">${escapeHtml(category)}</div>
    <div class="tool-list">
      ${groups[category].map(renderToolCard).join('')}
    </div>
  `).join('') || '<div class="no-results">No tools match your search.</div>';

  highlightActiveTool();
}

function renderNavItem(tool) {
  return `
    <button class="nav-item" data-id="${tool.id}">
      <i class="${tool.icon}"></i>
      <span>${escapeHtml(tool.name)}</span>
    </button>`;
}

function renderToolCard(tool) {
  return `
    <button class="tool-card" data-id="${tool.id}">
      <span class="icon-tile"><i class="${tool.icon}"></i></span>
      <b>${escapeHtml(tool.name)}</b>
      <small>${escapeHtml(tool.desc)}</small>
      <span class="open">Open <i class="fa-solid fa-arrow-right"></i></span>
    </button>`;
}

function highlightActiveTool() {
  const activeId = activeTool ? activeTool.id : '';
  dom.sidebar.querySelectorAll('.nav-item').forEach((item) => {
    item.classList.toggle('active', item.dataset.id === activeId);
  });
}

function numberAttrs(field) {
  return (field.min != null ? ` min="${field.min}"` : '') + (field.max != null ? ` max="${field.max}"` : '');
}

const fieldRenderers = {
  select: (field, id, value) => `
    <select id="${id}">
      ${field.options.map(([optionValue, optionLabel]) =>
        `<option value="${optionValue}"${optionValue == value ? ' selected' : ''}>${optionLabel}</option>`
      ).join('')}
    </select>`,

  range: (field, id, value) =>
    `<input type="range" id="${id}"${numberAttrs(field)} value="${value}" style="width:100%">`,

  percent: (field, id, value) => `
    <div class="range-row">
      <input type="range" id="${id}" min="${field.min}" max="${field.max}" value="${value}" data-pair="${id}-number">
      <input type="number" id="${id}-number" min="${field.min}" max="${field.max}" value="${value}" data-pair="${id}">
      <span>%</span>
    </div>`,

  number: (field, id, value) =>
    `<input type="number" id="${id}" step="any" value="${value}">`,

  text: (field, id, value) =>
    `<input type="text" id="${id}" value="${escapeHtml(value)}">`,
};

function fieldElementId(field) {
  return 'field-' + field.key;
}

function normalizeText(text) {
  return String(text)
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findTools(query) {
  const text = normalizeText(query);
  const words = text.split(' ').filter((word) => word.length > 2);

  return TOOLS
    .map((tool) => {
      const keywordScore = (tool.keywords || []).reduce((total, keyword) => {
        const normalized = normalizeText(keyword);
        return text.includes(normalized) ? total + normalized.length : total;
      }, 0);
      const searchable = normalizeText(tool.name + ' ' + tool.desc);
      const wordScore = words.filter((word) => searchable.includes(word)).length * 2;
      return { tool, score: keywordScore + wordScore };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.tool);
}

function renderHeroChips() {
  dom.heroChips.innerHTML = TOOLS
    .filter((tool) => tool.goal)
    .map((tool) => `<button type="button" data-goal="${tool.id}"><i class="${tool.icon}"></i> ${escapeHtml(tool.goal)}</button>`)
    .join('');
}

function showHeroResult(matches) {
  if (!matches.length) {
    dom.heroResult.innerHTML = '<div class="hero-empty">No exact match for that. Try other words, or pick one of the quick answers above.</div>';
    dom.heroResult.hidden = false;
    return;
  }

  const [best, ...others] = matches.slice(0, 3);
  const alternatives = others.map((tool) => `
    <button type="button" data-id="${tool.id}"><i class="${tool.icon}"></i> ${escapeHtml(tool.name)}</button>`).join('');

  dom.heroResult.innerHTML = `
    <div class="hero-pick">
      <span class="icon-tile"><i class="${best.icon}"></i></span>
      <div class="hero-pick-text">
        <small>Best match for you</small>
        <b>${escapeHtml(best.name)}</b>
        <span>${escapeHtml(best.desc)}</span>
      </div>
      <button type="button" class="hero-open" data-id="${best.id}">Open tool <i class="fa-solid fa-arrow-right"></i></button>
    </div>
    ${alternatives ? `<div class="hero-others"><small>Also try</small>${alternatives}</div>` : ''}`;
  dom.heroResult.hidden = false;
}

let advancedOpen = false;

function fieldHtml(tool, field) {
  const id = fieldElementId(field);
  const input = fieldRenderers[field.type](field, id, tool.values[field.key]);
  const hint = field.hint ? `<small class="hint">${field.hint}</small>` : '';
  return `<div class="field" data-key="${field.key}"><label for="${id}">${field.label}</label>${input}${hint}</div>`;
}

function renderToolFields(tool) {
  const mainFields = tool.fields.filter((field) => !field.advanced);
  const advancedFields = tool.fields.filter((field) => field.advanced);
  let html = mainFields.map((field) => fieldHtml(tool, field)).join('');

  if (advancedFields.length) {
    let group = null;
    let body = '';
    advancedFields.forEach((field) => {
      if (field.group !== group) {
        group = field.group;
        body += `<div class="adv-group">${group}</div>`;
      }
      body += fieldHtml(tool, field);
    });

    html += `
      <details class="advanced"${advancedOpen ? ' open' : ''}>
        <summary><i class="fa-solid fa-sliders"></i> Advanced settings</summary>
        <div class="adv-body">
          ${body}
          <button type="button" class="adv-reset" id="adv-reset"><i class="fa-solid fa-rotate-left"></i> Reset advanced settings</button>
        </div>
      </details>`;
  }

  dom.fields.innerHTML = html;
}

function refreshFieldState() {
  readSettings();
  updateFieldVisibility();
  updateImageVisibility();
}

function updateImageVisibility() {
  dom.imageField.hidden = !(activeTool && activeTool.usesImage && activeTool.usesImage());
}

function updateFieldVisibility() {
  if (!activeTool) return;

  activeTool.fields.forEach((field) => {
    const wrapper = dom.fields.querySelector(`[data-key="${field.key}"]`);
    if (!wrapper) return;

    wrapper.hidden = Boolean(field.showWhen) && !Object.entries(field.showWhen).every(
      ([key, value]) => activeTool.values[key] === value
    );
  });
}

function readSettings() {
  settings.ratio = dom.ratio.value;
  settings.duration = Math.max(1 / FPS, num(dom.duration.value, 5));
  settings.color = dom.color.value;
  settings.bg = dom.bg.value;

  if (!activeTool) return;

  activeTool.fields.forEach((field) => {
    const input = $(fieldElementId(field));
    if (!input) return;

    const value = ['range', 'number', 'percent'].includes(field.type) ? num(input.value, field.default) : input.value;
    settings[field.key] = value;
    activeTool.values[field.key] = value;
  });
}

function route() {
  activeTool = TOOLS.find((tool) => tool.id === location.hash.slice(1)) || null;

  dom.home.hidden = Boolean(activeTool);
  dom.studio.hidden = !activeTool;
  document.body.classList.remove('nav-open');
  document.title = activeTool ? activeTool.name + ' — ' + APP_TITLE : APP_TITLE;
  highlightActiveTool();

  if (!activeTool) return;

  dom.toolIcon.className = activeTool.icon;
  dom.toolName.textContent = activeTool.name;
  dom.toolDesc.textContent = activeTool.desc;

  if (!activeTool.values) {
    activeTool.values = {};
    activeTool.fields.forEach((field) => { activeTool.values[field.key] = field.default; });
  }

  renderToolFields(activeTool);
  refreshFieldState();
  initializeOverlaySize();
  restartPlayer();
  setProgress(0, '');
}

const previewCtx = dom.canvas.getContext('2d');
const player = { playing: true, time: 0, shownDuration: 0, lastTimestamp: 0 };

const MIRRORED_ALIGN = { left: 'right', right: 'left' };

function drawMirrored(ctx, width, drawContent) {
  const nativeFillText = ctx.fillText;
  const nativeDrawImage = ctx.drawImage;

  ctx.fillText = function (text, x, y, maxWidth) {
    this.save();
    this.translate(x, y);
    this.scale(-1, 1);
    this.textAlign = MIRRORED_ALIGN[this.textAlign] || this.textAlign;
    nativeFillText.call(this, text, 0, 0, maxWidth);
    this.restore();
  };

  ctx.drawImage = function (image, x, y, w, h) {
    this.save();
    this.translate(x + w / 2, 0);
    this.scale(-1, 1);
    nativeDrawImage.call(this, image, -w / 2, y, w, h);
    this.restore();
  };

  ctx.save();
  ctx.translate(width, 0);
  ctx.scale(-1, 1);
  try {
    drawContent();
  } finally {
    ctx.restore();
    delete ctx.fillText;
    delete ctx.drawImage;
  }
}

// Start delay first, then videos shorter than the fit length play the same
// animation sped up, so the intro, the main motion and the outro always fit.
// Longer videos keep the intro/outro speed and stretch the main motion
// (counting, filling) instead. Both can be changed in Advanced settings.
function drawToolContent(ctx, tool, width, height, time, duration) {
  const delay = probing ? 0 : Math.max(0, num(settings.delay, 0));
  const real = duration - delay;
  let t = time - delay;
  let d = real;

  if (real <= 0.001 || t < 0) return;

  if (settings.fit !== 'off') {
    const reference = Math.max(0.5, num(settings.ref, REFERENCE_DURATION));
    if (d < reference) {
      t *= reference / d;
      d = reference;
    }
  }

  timing = computeTiming(d);
  timing.frame = (d / real) / FPS;

  if (tool.isRtl && tool.isRtl()) {
    drawMirrored(ctx, width, () => tool.draw(ctx, width, height, t, d));
    return;
  }
  tool.draw(ctx, width, height, t, d);
}

const boundsProbe = { canvas: document.createElement('canvas'), key: '', bounds: null };

function getContentBounds(tool, duration) {
  probing = true;
  try {
    return measureContentBounds(tool, duration);
  } finally {
    probing = false;
  }
}

function measureContentBounds(tool, duration) {
  const key = [
    tool.id,
    imageState.img ? imageState.token : 0,
    JSON.stringify(settings, (name, value) => (name === 'position' || name === 'size' ? undefined : value)),
  ].join('|');
  if (boundsProbe.key === key) return boundsProbe.bounds;

  const [width, height] = getVideoSize(PREVIEW_SHORT_SIDE);
  const canvas = boundsProbe.canvas;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;

  [duration * 0.5, Math.max(duration * 0.5, duration - 1)].forEach((time) => {
    ctx.clearRect(0, 0, width, height);
    drawToolContent(ctx, tool, width, height, time, duration);
    const pixels = ctx.getImageData(0, 0, width, height).data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels[(y * width + x) * 4 + 3] <= 12) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  });

  boundsProbe.key = key;
  boundsProbe.bounds = right < 0
    ? { left: 0, top: 0, width: 1, height: 1 }
    : { left: left / width, top: top / height, width: (right - left + 1) / width, height: (bottom - top + 1) / height };
  return boundsProbe.bounds;
}

const OVERLAY_MARGIN = 0.04;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// Content that already spans the whole frame on an axis (full-width banner,
// film-leader crosshair) is full-bleed, so it gets no safe margin there and
// keeps its natural size instead of shrinking inwards on every ratio.
function getOverlayMargins(bounds, width, height) {
  const margin = Math.min(width, height) * OVERLAY_MARGIN;
  return {
    x: bounds.width >= 0.985 ? 0 : margin,
    y: bounds.height >= 0.985 ? 0 : margin,
  };
}

function getMaxOverlayScale(bounds, width, height) {
  const margins = getOverlayMargins(bounds, width, height);
  return Math.min(
    (width - margins.x * 2) / (bounds.width * width),
    (height - margins.y * 2) / (bounds.height * height)
  );
}

// The overlay size is stored as an absolute scale (1 = natural size, measured
// against the short side of the video), so it means the same thing on every
// ratio. The percent slider is just a view of it: 100% = biggest that fits
// the current ratio, and it is recalculated whenever the ratio changes.
function getCurrentMaxScale() {
  const [width, height] = getVideoSize(PREVIEW_SHORT_SIDE);
  return getMaxOverlayScale(getContentBounds(activeTool, settings.duration), width, height);
}

function syncOverlaySlider() {
  if (!activeTool || !activeTool.overlay) return;

  const percent = clamp(Math.round(activeTool.overlayScale / getCurrentMaxScale() * 100), 1, 10000);
  ['field-size', 'field-size-number'].forEach((id) => {
    const input = $(id);
    if (input) input.value = percent;
  });
  activeTool.values.size = percent;
  settings.size = percent;
}

function initializeOverlaySize() {
  if (!activeTool.overlay) return;

  if (!activeTool.sizeReady) {
    activeTool.overlayScale = Math.min(1, getCurrentMaxScale());
    activeTool.sizeReady = true;
  }
  syncOverlaySlider();
}

function alignOverlayAxis(side, startSide, endSide, available, length, margin) {
  if (side === startSide) return margin;
  if (side === endSide) return available - margin - length;
  return (available - length) / 2;
}

function getOverlayTransform(bounds, width, height) {
  const margins = getOverlayMargins(bounds, width, height);
  const scale = activeTool.overlayScale || 1;
  const boxX = bounds.left * width;
  const boxY = bounds.top * height;
  const boxWidth = bounds.width * width;
  const boxHeight = bounds.height * height;
  const scaledWidth = boxWidth * scale;
  const scaledHeight = boxHeight * scale;

  let left = boxX + (boxWidth - scaledWidth) / 2;
  let top = boxY + (boxHeight - scaledHeight) / 2;

  if (settings.position && settings.position !== 'auto') {
    const [vertical, horizontal] = settings.position === 'center' ? ['middle', 'center'] : settings.position.split('-');
    left = alignOverlayAxis(horizontal, 'left', 'right', width, scaledWidth, margins.x);
    top = alignOverlayAxis(vertical, 'top', 'bottom', height, scaledHeight, margins.y);
  }

  if (scaledWidth <= width - margins.x * 2) left = clamp(left, margins.x, width - margins.x - scaledWidth);
  if (scaledHeight <= height - margins.y * 2) top = clamp(top, margins.y, height - margins.y - scaledHeight);

  return { x: left - boxX * scale, y: top - boxY * scale, scale };
}

const effectsLayer = { canvas: null, ctx: null };

function hasFrameEffects() {
  return num(settings.opacity, 100) !== 100
    || num(settings.rotate, 0) !== 0
    || num(settings.offsetX, 0) !== 0
    || num(settings.offsetY, 0) !== 0
    || settings.flip === 'on';
}

function paintTool(ctx, width, height, time) {
  if (!activeTool.overlay) {
    drawToolContent(ctx, activeTool, width, height, time, settings.duration);
    return;
  }

  const transform = getOverlayTransform(getContentBounds(activeTool, settings.duration), width, height);
  ctx.save();
  ctx.translate(transform.x, transform.y);
  ctx.scale(transform.scale, transform.scale);
  drawToolContent(ctx, activeTool, width, height, time, settings.duration);
  ctx.restore();
}

function renderFrame(ctx, width, height, time) {
  ctx.fillStyle = settings.bg;
  ctx.fillRect(0, 0, width, height);

  if (!hasFrameEffects()) {
    paintTool(ctx, width, height, time);
    return;
  }

  // Opacity, rotation, nudge and mirror are applied to the finished tool
  // drawing, so they work the same for every tool.
  if (!effectsLayer.canvas) {
    effectsLayer.canvas = document.createElement('canvas');
    effectsLayer.ctx = effectsLayer.canvas.getContext('2d');
  }
  if (effectsLayer.canvas.width !== width || effectsLayer.canvas.height !== height) {
    effectsLayer.canvas.width = width;
    effectsLayer.canvas.height = height;
  } else {
    effectsLayer.ctx.clearRect(0, 0, width, height);
  }

  paintTool(effectsLayer.ctx, width, height, time);

  ctx.save();
  ctx.globalAlpha = clamp(num(settings.opacity, 100) / 100, 0, 1);
  ctx.translate(width / 2 + num(settings.offsetX, 0) / 100 * width, height / 2 + num(settings.offsetY, 0) / 100 * height);
  ctx.rotate(num(settings.rotate, 0) * Math.PI / 180);
  ctx.scale(settings.flip === 'on' ? -1 : 1, 1);
  ctx.drawImage(effectsLayer.canvas, -width / 2, -height / 2);
  ctx.restore();
}

function setPlayButton(isPlaying) {
  dom.play.innerHTML = isPlaying
    ? '<i class="fa-solid fa-pause"></i> Pause'
    : '<i class="fa-solid fa-play"></i> Play';
}

function restartPlayer() {
  player.playing = true;
  player.time = 0;
  setPlayButton(true);
}

function playerLoop(now) {
  requestAnimationFrame(playerLoop);
  if (!activeTool) return;

  readSettings();

  const [width, height] = getVideoSize(PREVIEW_SHORT_SIDE);
  if (dom.canvas.width !== width || dom.canvas.height !== height) {
    dom.canvas.width = width;
    dom.canvas.height = height;
  }

  if (player.shownDuration !== settings.duration) {
    player.shownDuration = settings.duration;
    dom.scrub.max = settings.duration * 100;
  }

  // Advance by the time that passed instead of recomputing from a start time,
  // so changing the duration while playing never makes the preview jump.
  const elapsed = player.lastTimestamp ? Math.min(0.25, (now - player.lastTimestamp) / 1000) : 0;
  player.lastTimestamp = now;

  if (player.playing) {
    player.time += elapsed;
    if (player.time >= settings.duration) player.time %= settings.duration;
    dom.scrub.value = player.time * 100;
  }
  player.time = Math.min(player.time, settings.duration - 0.001);

  renderFrame(previewCtx, width, height, player.time);
  dom.time.textContent = player.time.toFixed(1) + ' / ' + settings.duration.toFixed(1) + 's';
}

const MP4_TIMESCALE = FPS * 1000;
const MP4_FRAME_DURATION = MP4_TIMESCALE / FPS;

function uint32(...values) {
  const bytes = [];
  values.forEach((v) => bytes.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255));
  return bytes;
}

function uint16(...values) {
  const bytes = [];
  values.forEach((v) => bytes.push((v >> 8) & 255, v & 255));
  return bytes;
}

function ascii(text) {
  return [...text].map((char) => char.charCodeAt(0));
}

function box(type, ...children) {
  const size = 8 + children.reduce((sum, child) => sum + child.length, 0);
  const bytes = new Uint8Array(size);

  new DataView(bytes.buffer).setUint32(0, size);
  bytes.set(ascii(type), 4);

  let offset = 8;
  children.forEach((child) => {
    bytes.set(child, offset);
    offset += child.length;
  });
  return bytes;
}

const IDENTITY_MATRIX = uint32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

function buildSampleTable(samples, avcConfig, width, height, mdatOffset) {
  const count = samples.length;
  const keyFrameNumbers = [];
  samples.forEach((sample, index) => { if (sample.isKey) keyFrameNumbers.push(index + 1); });

  const videoFormat = box('avc1',
    [0, 0, 0, 0, 0, 0], uint16(1),
    uint16(0, 0), uint32(0, 0, 0),
    uint16(width, height),
    uint32(0x480000, 0x480000, 0),
    uint16(1),
    new Array(32).fill(0),
    uint16(24, 0xffff),
    box('avcC', avcConfig)
  );

  return box('stbl',
    box('stsd', uint32(0, 1), videoFormat),
    box('stts', uint32(0, 1, count, MP4_FRAME_DURATION)),
    box('stsc', uint32(0, 1, 1, count, 1)),
    box('stsz', uint32(0, 0, count), uint32(...samples.map((s) => s.data.length))),
    box('stco', uint32(0, 1, mdatOffset)),
    box('stss', uint32(0, keyFrameNumbers.length, ...keyFrameNumbers))
  );
}

function buildMovieBox(sampleTable, totalDuration, width, height) {
  return box('moov',
    box('mvhd',
      uint32(0, 0, 0, MP4_TIMESCALE, totalDuration, 0x10000),
      uint16(0x100, 0), uint32(0, 0),
      IDENTITY_MATRIX,
      uint32(0, 0, 0, 0, 0, 0, 2)
    ),
    box('trak',
      box('tkhd',
        uint32(7, 0, 0, 1, 0, totalDuration, 0, 0),
        uint16(0, 0, 0, 0),
        IDENTITY_MATRIX,
        uint32(width << 16, height << 16)
      ),
      box('mdia',
        box('mdhd', uint32(0, 0, 0, MP4_TIMESCALE, totalDuration), uint16(0x55c4, 0)),
        box('hdlr', uint32(0, 0), ascii('vide'), uint32(0, 0, 0), ascii('VideoHandler'), [0]),
        box('minf',
          box('vmhd', uint32(1), uint16(0, 0, 0, 0)),
          box('dinf', box('dref', uint32(0, 1), box('url ', uint32(1)))),
          sampleTable
        )
      )
    )
  );
}

function muxMp4(samples, avcConfig, width, height) {
  const fileType = box('ftyp', ascii('isom'), uint32(512), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41'));

  const dataSize = samples.reduce((sum, sample) => sum + sample.data.length, 0);
  const mediaDataHeader = new Uint8Array(8);
  new DataView(mediaDataHeader.buffer).setUint32(0, dataSize + 8);
  mediaDataHeader.set(ascii('mdat'), 4);

  const mdatOffset = fileType.length + 8;
  const totalDuration = samples.length * MP4_FRAME_DURATION;
  const sampleTable = buildSampleTable(samples, avcConfig, width, height, mdatOffset);
  const movie = buildMovieBox(sampleTable, totalDuration, width, height);

  return new Blob(
    [fileType, mediaDataHeader, ...samples.map((s) => s.data), movie],
    { type: 'video/mp4' }
  );
}

function setProgress(fraction, message) {
  dom.progressBar.style.width = (fraction * 100) + '%';
  if (message != null) dom.status.textContent = message;
}

async function encodeWithWebCodecs(canvas, ctx, width, height, frameCount) {
  const config = {
    codec: 'avc1.640034',
    width,
    height,
    bitrate: Math.round(width * height * FPS * 0.12),
    framerate: FPS,
    avc: { format: 'avc' },
  };

  const support = await VideoEncoder.isConfigSupported(config);
  if (!support.supported) throw new Error('H.264 is not supported by this browser');

  let avcConfig = null;
  let encoderError = null;
  const samples = [];

  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      const description = metadata && metadata.decoderConfig && metadata.decoderConfig.description;
      if (description) {
        avcConfig = new Uint8Array(description.buffer || description, description.byteOffset || 0, description.byteLength);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, isKey: chunk.type === 'key' });
    },
    error: (error) => { encoderError = error; },
  });
  encoder.configure(config);

  for (let i = 0; i < frameCount; i++) {
    if (encoderError) throw encoderError;

    renderFrame(ctx, width, height, i / FPS);

    const frame = new VideoFrame(canvas, {
      timestamp: Math.round(i * 1e6 / FPS),
      duration: Math.round(1e6 / FPS),
    });
    encoder.encode(frame, { keyFrame: i % FPS === 0 });
    frame.close();

    while (encoder.encodeQueueSize > 8) await sleep(4);
    if (i % 5 === 0) {
      setProgress(i / frameCount * 0.95, 'Rendering frame ' + i + ' / ' + frameCount);
      await sleep(0);
    }
  }

  await encoder.flush();
  encoder.close();

  if (encoderError || !avcConfig || !samples.length) {
    throw encoderError || new Error('The encoder returned no data');
  }
  return { blob: muxMp4(samples, avcConfig, width, height), extension: 'mp4' };
}

function recordWithMediaRecorder(canvas, ctx, width, height) {
  return new Promise((resolve, reject) => {
    if (!window.MediaRecorder) {
      reject(new Error('Export is not supported in this browser. Please use Chrome or Edge.'));
      return;
    }

    const mimeType = [
      'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm',
    ].find((type) => MediaRecorder.isTypeSupported(type));

    const recorder = new MediaRecorder(canvas.captureStream(FPS), {
      mimeType,
      videoBitsPerSecond: Math.round(width * height * FPS * 0.12),
    });

    const parts = [];
    recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
    recorder.onstop = () => resolve({
      blob: new Blob(parts, { type: mimeType.split(';')[0] }),
      extension: mimeType.includes('mp4') ? 'mp4' : 'webm',
    });

    recorder.start();
    const startedAt = performance.now();

    (function tick() {
      const time = (performance.now() - startedAt) / 1000;
      if (time >= settings.duration) {
        recorder.stop();
        return;
      }
      renderFrame(ctx, width, height, time);
      setProgress(time / settings.duration * 0.95, 'Recording in real time...');
      requestAnimationFrame(tick);
    })();
  });
}

function downloadBlob(blob, fileName) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

async function exportVideo() {
  readSettings();
  dom.exportButton.disabled = true;

  const [width, height] = getVideoSize(Number(dom.quality.value));
  const frameCount = Math.round(settings.duration * FPS);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  try {
    setProgress(0, 'Starting...');

    let result;
    try {
      if (!window.VideoEncoder) throw null;
      result = await encodeWithWebCodecs(canvas, ctx, width, height, frameCount);
    } catch (error) {
      if (error) console.warn(error);
      result = await recordWithMediaRecorder(canvas, ctx, width, height);
    }

    const label = (activeTool.fileName ? activeTool.fileName() : activeTool.id)
      .replace(/[^\w\u0600-\u06FF]+/g, '-')
      .slice(0, 30);
    downloadBlob(result.blob, `${label}-${width}x${height}.${result.extension}`);

    const note = result.extension === 'webm' ? ' (this browser cannot make MP4)' : '';
    setProgress(1, `Done: ${width}×${height} ${result.extension.toUpperCase()}${note}`);
  } catch (error) {
    console.error(error);
    setProgress(0, error.message || 'Export failed');
  }

  dom.exportButton.disabled = false;
}

dom.search.addEventListener('input', renderMenu);

function handleMenuClick(event) {
  const item = event.target.closest('[data-id]');
  if (item) location.hash = item.dataset.id;
}
dom.sidebar.addEventListener('click', handleMenuClick);
dom.cards.addEventListener('click', handleMenuClick);
dom.heroResult.addEventListener('click', handleMenuClick);

dom.heroForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (dom.heroInput.value.trim()) showHeroResult(findTools(dom.heroInput.value));
});

dom.heroChips.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-goal]');
  if (!chip) return;

  dom.heroInput.value = chip.textContent.trim();
  showHeroResult([TOOLS.find((tool) => tool.id === chip.dataset.goal)]);
});

dom.menuToggle.addEventListener('click', () => document.body.classList.toggle('nav-open'));

function getPairedInput(input) {
  return input.dataset.pair ? $(input.dataset.pair) : null;
}

dom.fields.addEventListener('input', (event) => {
  const pair = getPairedInput(event.target);
  if (pair && event.target.value !== '') pair.value = event.target.value;
  refreshFieldState();

  if (activeTool && activeTool.overlay) {
    if (event.target.id === 'field-size' || event.target.id === 'field-size-number') {
      const percent = Number(event.target.value);
      if (percent > 0) activeTool.overlayScale = percent / 100 * getCurrentMaxScale();
    } else {
      syncOverlaySlider();
    }
  }
});

[dom.ratio, dom.duration].forEach((input) => {
  input.addEventListener('input', () => {
    readSettings();
    syncOverlaySlider();
  });
});

dom.fields.addEventListener('change', (event) => {
  const pair = getPairedInput(event.target);
  if (pair && event.target.type === 'number') event.target.value = pair.value;
});

dom.fields.addEventListener('toggle', (event) => {
  if (event.target.matches && event.target.matches('details.advanced')) advancedOpen = event.target.open;
}, true);

dom.fields.addEventListener('click', (event) => {
  if (!activeTool || !event.target.closest('#adv-reset')) return;

  activeTool.fields.filter((field) => field.advanced).forEach((field) => {
    const input = $(fieldElementId(field));
    if (input) input.value = field.default;
    activeTool.values[field.key] = field.default;
  });
  refreshFieldState();
});

dom.play.addEventListener('click', () => {
  player.playing = !player.playing;
  setPlayButton(player.playing);
});

dom.scrub.addEventListener('input', (event) => {
  player.time = event.target.value / 100;
  player.playing = false;
  setPlayButton(false);
});

dom.imageUrl.addEventListener('change', () => loadImage(dom.imageUrl.value.trim()));

dom.imageUpload.addEventListener('click', () => dom.imageFile.click());

dom.imageFile.addEventListener('change', () => {
  const file = dom.imageFile.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    dom.imageUrl.value = '';
    loadImage(reader.result);
    setImageNote('Uploaded: ' + file.name);
  };
  reader.onerror = () => setImageNote("Couldn't read that file.", true);
  reader.readAsDataURL(file);
  dom.imageFile.value = '';
});

dom.imageClear.addEventListener('click', () => {
  dom.imageUrl.value = '';
  loadImage('');
});

dom.exportButton.addEventListener('click', exportVideo);
window.addEventListener('hashchange', route);

renderHeroChips();
renderMenu();
route();
requestAnimationFrame(playerLoop);