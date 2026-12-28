import * as THREE from 'three';

export interface SceneHandle {
  dispose(): void;
}

export function mountPlaceholderScene(container: HTMLElement): SceneHandle {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(container.clientWidth || 1, container.clientHeight || 1);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x121a22);
  const camera = new THREE.PerspectiveCamera(
    60,
    (container.clientWidth || 1) / (container.clientHeight || 1),
    0.1,
    100,
  );
  camera.position.set(2.4, 1.8, 3.2);
  camera.lookAt(0, 0, 0);

  const cube = new THREE.Mesh(
    new THREE.BoxGeometry(1.2, 1.2, 1.2),
    new THREE.MeshStandardMaterial({ color: 0x5c9ded, roughness: 0.6 }),
  );
  scene.add(cube);
  scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x1a2230, 1.4));
  const light = new THREE.DirectionalLight(0xffffff, 1.2);
  light.position.set(3, 5, 2);
  scene.add(light);

  const clock = new THREE.Clock();
  let frame = 0;
  const render = () => {
    frame = requestAnimationFrame(render);
    const t = clock.getElapsedTime();
    cube.rotation.set(t * 0.25, t * 0.4, 0);
    renderer.render(scene, camera);
  };
  render();

  return {
    dispose() {
      cancelAnimationFrame(frame);
      cube.geometry.dispose();
      (cube.material as THREE.Material).dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
