// Iconos del inventario: cada modelo 3D se dibuja una vez en un lienzo pequeño.
// Si los modelos GLB aún no están cargados, se generan siluetas nítidas en 2D.
import * as THREE from 'three';

const ICONS = {
  rifle: 'gun_rifle', shotgun: 'gun_shotgun', smg: 'gun_smg', sniper: 'gun_sniper',
  shield: 'pickup_shield', med: 'pickup_med',
};

function drawFallbackIcon(id, size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  if (!g) return '';
  g.scale(size / 128, size / 128);
  g.lineJoin = 'round';
  g.lineCap = 'round';

  if (id === 'smg') {
    g.fillStyle = '#f4d04d';
    g.strokeStyle = '#1b1404';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(22, 54); g.lineTo(86, 54); g.lineTo(86, 62); g.lineTo(106, 62); g.lineTo(106, 69);
    g.lineTo(84, 69); g.lineTo(80, 74); g.lineTo(66, 74); g.lineTo(62, 102); g.lineTo(52, 100);
    g.lineTo(55, 74); g.lineTo(42, 74); g.lineTo(36, 94); g.lineTo(25, 92); g.lineTo(30, 72);
    g.lineTo(18, 72); g.lineTo(18, 58); g.closePath();
    g.fill(); g.stroke();
    g.fillStyle = '#ffffff'; g.fillRect(46, 48, 18, 5);
  } else if (id === 'rifle') {
    g.fillStyle = '#2de2c8';
    g.strokeStyle = '#041a18';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(12, 60); g.lineTo(32, 56); g.lineTo(40, 52); g.lineTo(90, 52); g.lineTo(90, 57);
    g.lineTo(116, 57); g.lineTo(116, 63); g.lineTo(88, 63); g.lineTo(82, 71); g.lineTo(66, 71);
    g.lineTo(62, 98); g.lineTo(52, 95); g.lineTo(56, 71); g.lineTo(42, 71); g.lineTo(35, 90);
    g.lineTo(26, 88); g.lineTo(30, 70); g.lineTo(12, 74); g.closePath();
    g.fill(); g.stroke();
    g.fillStyle = '#ffffff'; g.fillRect(50, 45, 22, 6);
  } else if (id === 'shotgun') {
    g.fillStyle = '#ff8a3c';
    g.strokeStyle = '#1f0d03';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(12, 68); g.lineTo(34, 58); g.lineTo(112, 54); g.lineTo(112, 62);
    g.lineTo(84, 64); g.lineTo(82, 70); g.lineTo(52, 70); g.lineTo(34, 80);
    g.lineTo(16, 84); g.closePath();
    g.fill(); g.stroke();
    g.fillStyle = '#ffd2b3'; g.fillRect(62, 63, 24, 6);
  } else if (id === 'sniper') {
    g.fillStyle = '#ff4d5e';
    g.strokeStyle = '#1d0408';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(10, 64); g.lineTo(34, 58); g.lineTo(86, 56); g.lineTo(120, 56); g.lineTo(120, 61);
    g.lineTo(84, 62); g.lineTo(76, 70); g.lineTo(56, 70); g.lineTo(50, 86); g.lineTo(42, 84);
    g.lineTo(45, 70); g.lineTo(32, 70); g.lineTo(14, 78); g.closePath();
    g.fill(); g.stroke();
    g.fillStyle = '#ffffff'; g.fillRect(46, 44, 34, 9);
  } else if (id === 'shield') {
    g.fillStyle = '#5ab8ff';
    g.strokeStyle = '#051a2c';
    g.lineWidth = 3.5;
    g.beginPath();
    g.moveTo(64, 22); g.lineTo(98, 36); g.lineTo(94, 72); g.quadraticCurveTo(88, 96, 64, 108);
    g.quadraticCurveTo(40, 96, 34, 72); g.lineTo(30, 36); g.closePath();
    g.fill(); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.65)';
    g.fillRect(60, 42, 8, 42);
    g.fillRect(43, 59, 42, 8);
  } else if (id === 'med') {
    g.fillStyle = '#3ddc84';
    g.strokeStyle = '#041f11';
    g.lineWidth = 3.5;
    g.beginPath();
    g.roundRect(28, 34, 72, 62, 10);
    g.fill(); g.stroke();
    g.fillStyle = '#eafff3';
    g.fillRect(58, 46, 12, 38);
    g.fillRect(45, 59, 38, 12);
  }
  return c.toDataURL('image/png');
}

export function makeIcons(assets, size = 128) {
  const out = {};
  let renderer = null;
  const hasAnyModel = Object.values(ICONS).some((name) => !!assets.model(name));
  if (hasAnyModel) {
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
      renderer.setSize(size, size, false);
      renderer.setClearColor(0x000000, 0);
    } catch {
      renderer = null;
    }
  }
  const scene = renderer ? new THREE.Scene() : null;
  if (scene) {
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 2.4));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 3, 4);
    scene.add(key);
  }
  const camera = renderer ? new THREE.OrthographicCamera(-0.56, 0.56, 0.56, -0.56, 0.1, 10) : null;

  for (const [id, name] of Object.entries(ICONS)) {
    const model = assets.model(name);
    if (!model || !renderer) {
      out[id] = drawFallbackIcon(id, size);
      continue;
    }
    const group = new THREE.Group(), s = model.size, k = 1 / Math.max(s.x, s.y, s.z);
    for (const p of model.parts) {
      const mesh = new THREE.Mesh(p.geometry, p.material);
      mesh.scale.set(s.x * k, s.y * k, s.z * k);
      mesh.position.y = -s.y * k / 2;
      group.add(mesh);
    }
    const gun = name.startsWith('gun_');
    camera.position.set(gun ? 3 : 1.8, gun ? 0.25 : 1.2, gun ? 0.5 : 2.4);
    camera.lookAt(0, 0, 0);
    scene.add(group);
    renderer.render(scene, camera);
    out[id] = renderer.domElement.toDataURL('image/png');
    scene.remove(group);
  }
  if (renderer) {
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return out;
}
