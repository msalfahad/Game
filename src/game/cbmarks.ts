import * as THREE from 'three';
import { prefs } from '../core/prefs';
import { HITBOX_RADIUS, type Player } from './player';

// Colour-blind player markers (SETTINGS > PLAYER SHAPES). Each player slot gets
// a white shape — circle, triangle, square, diamond — floating over the hero,
// the same shape that is printed on that player's score card. Colour alone
// (green / orange / red heroes) is not enough for red-green colour blindness.

const tex: (THREE.Texture | null)[] = [null, null, null, null];

function shapeTex(i: number): THREE.Texture {
  const hit = tex[i];
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.lineJoin = 'round';
  g.beginPath();
  if (i === 0) g.arc(32, 32, 21, 0, Math.PI * 2);
  else if (i === 1) { g.moveTo(32, 9); g.lineTo(56, 52); g.lineTo(8, 52); g.closePath(); }
  else if (i === 2) g.rect(12, 12, 40, 40);
  else { g.moveTo(32, 6); g.lineTo(58, 32); g.lineTo(32, 58); g.lineTo(6, 32); g.closePath(); }
  g.lineWidth = 9; g.strokeStyle = '#0D1026'; g.stroke();
  g.fillStyle = '#fff'; g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  tex[i] = t;
  return t;
}

/** Add the shape markers to a freshly built roster (no-op unless the setting is on). */
export function markPlayers(players: Player[]) {
  if (!prefs.cb) return;
  for (const p of players) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: shapeTex(p.index % 4), depthTest: false, transparent: true }));
    s.scale.setScalar(1.5);
    s.position.y = HITBOX_RADIUS * 2.15 + 1.5;
    s.renderOrder = 20;
    p.group.add(s);
  }
}
