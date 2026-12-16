const images = new Map<string, HTMLCanvasElement>();

export function spectatorMarkerImage(color: string, dim: boolean) {
  const key = color + (dim ? '-dim' : '');
  const cached = images.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.beginPath();
  ctx.arc(32, 32, 24, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = '#18232e';
  ctx.stroke();
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'white';
  ctx.stroke();
  if (dim) {
    ctx.fillStyle = 'rgba(50, 50, 50, .45)';
    ctx.fill();
  }
  images.set(key, canvas);
  return canvas;
}
