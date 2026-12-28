// Preset avatars: an animal emoji on a coloured circle. Stored as "<animal>:<colour>" (e.g. "fox:coral").
export const ANIMALS = {
  puzzle: '🧩', fox: '🦊', owl: '🦉', cat: '🐱', panda: '🐼', robot: '🤖',
  rocket: '🚀', star: '⭐', moon: '🌙', bulb: '💡', crown: '👑', ghost: '👻',
};
export const COLORS = {
  coral: '#ff6f61', teal: '#0f766e', indigo: '#4f46e5', amber: '#f59e0b', rose: '#e11d48', sky: '#0284c7',
};
export const DEFAULT_AVATAR = 'puzzle:coral';

/** Turn any stored value into a safe {animal, color, emoji, hex}; anything unknown falls back to the default. */
export function parseAvatar(spec) {
  const [a, c] = String(spec ?? '').split(':');
  const animal = Object.hasOwn(ANIMALS, a) ? a : 'puzzle';
  const color = Object.hasOwn(COLORS, c) ? c : 'coral';
  return { animal, color, key: `${animal}:${color}`, emoji: ANIMALS[animal], hex: COLORS[color] };
}
export const isValidAvatar = (spec) => typeof spec === 'string' && parseAvatar(spec).key === spec;

/** A small round avatar element (browser only). */
export function avatarElement(spec, size = 36) {
  const { emoji, hex, animal, color } = parseAvatar(spec);
  const el = document.createElement('span');
  el.className = 'avatar';
  el.textContent = emoji;
  el.style.setProperty('--avatar-bg', hex);
  el.style.setProperty('--avatar-size', size + 'px');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', `${color} ${animal} avatar`);
  return el;
}
