import * as THREE from 'three';
import { log, pipeWorkerLogs } from '../logger';

interface VoxelGeometryData {
  point_count: number;
  face_count: number;
  positions: Uint8Array; // Uint8 voxel grid coords, 3 per vertex (4 verts per face)
  uvs: Uint8Array;       // Uint8 UV coords, 2 per vertex, normalized to [0,1]
  indices: Uint32Array;  // triangle indices (6 per face = 2 triangles per quad)
}

interface VoxelWorkerResult {
  geometryData: VoxelGeometryData;
  resolution: number;
  origin: number[];
}

export class VoxelMap {
  private scene: THREE.Scene;
  private mesh: THREE.Mesh | null = null;
  private material: THREE.MeshBasicMaterial;
  private worker: Worker | null = null;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingData: unknown = null;
  private bounds: THREE.Box3 | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // APK: MeshBasicMaterial with axisColor4.png texture, NearestFilter, DoubleSide
    const texture = new THREE.TextureLoader().load('/models/axisColor4.png');
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;

    this.material = new THREE.MeshBasicMaterial({
      map: texture,
      side: THREE.DoubleSide,
      transparent: false,
    });

    this.initWorker();
  }

  private initWorker(): void {
    try {
      this.worker = new Worker(
        new URL('../../workers/voxel-worker.ts', import.meta.url),
        { type: 'module' },
      );
      pipeWorkerLogs(this.worker, 'scene');

      this.worker.onmessage = (e: MessageEvent<VoxelWorkerResult>) => {
        // pipeWorkerLogs uses addEventListener, but .onmessage still
        // fires for every message — skip log frames so applyGeometry
        // doesn't try to interpret them as a geometry payload.
        if ((e.data as unknown as { type?: string } | undefined)?.type === '__log__') return;
        this.applyGeometry(e.data);
      };

      this.worker.onerror = (err) => {
        log.scene.error('[go2:voxel] Worker error:', err);
      };

      log.scene.info('[go2:voxel] Worker initialized');
    } catch (err) {
      log.scene.error('[go2:voxel] Failed to create worker:', err);
    }
  }

  /** Send raw voxel_map_compressed data to the worker for decompression. */
  processCompressed(data: unknown): void {
    if (!this.worker) return;

    // Throttle to 150ms (matching APK)
    this.pendingData = data;
    if (this.throttleTimer) return;

    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      if (this.pendingData) {
        this.worker!.postMessage(this.pendingData);
        this.pendingData = null;
      }
    }, 150);
  }

  private decodedAt = -Infinity;
  programCloud(pose?: {x:number; y:number; z:number; yaw:number}) {
    if (!this.mesh || performance.now()-this.decodedAt>1000) return null;
    const pos=this.mesh.geometry.getAttribute('position');
    const stride=Math.max(4,4*Math.ceil(pos.count/80000));
    const points=new Float32Array(2*Math.ceil(pos.count/stride));
    let distance=Infinity, bearing=0;
    const {position:origin,scale}=this.mesh;
    for(let i=0,j=0;i<pos.count;i+=stride) {
      if (pose) {
        const z=origin.z+pos.getZ(i)*scale.z-pose.z;
        const x=origin.x+pos.getX(i)*scale.x-pose.x, y=origin.y+pos.getY(i)*scale.y-pose.y;
        const r=Math.hypot(x,y);
        if (Math.abs(z)<.12 && r>.25 && r<distance) {
          distance=r;
          const angle=Math.atan2(y,x)-pose.yaw;
          bearing=Math.atan2(Math.sin(angle),Math.cos(angle));
        }
      }
      points[j++]=pos.getX(i)*400/256;
      points[j++]=400-pos.getY(i)*400/256;
    }
    return {at:this.decodedAt,points,nearest:Number.isFinite(distance)?{distance,bearing}:null};
  }

  private applyGeometry(result: VoxelWorkerResult): void {
    const { geometryData, resolution, origin } = result;

    this.decodedAt = -Infinity;
    if (geometryData.face_count === 0) return;
    this.decodedAt = performance.now();

    // Ensure typed arrays after worker postMessage
    const positions = geometryData.positions instanceof Uint8Array
      ? geometryData.positions
      : new Uint8Array(geometryData.positions as unknown as ArrayBuffer);
    const uvs = geometryData.uvs instanceof Uint8Array
      ? geometryData.uvs
      : new Uint8Array(geometryData.uvs as unknown as ArrayBuffer);
    const indices = geometryData.indices instanceof Uint32Array
      ? geometryData.indices
      : new Uint32Array((geometryData.indices as unknown as Uint8Array).buffer);

    // Remove old mesh
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
    }

    const geometry = new THREE.BufferGeometry();

    // Positions: Uint8 voxel grid coordinates, 3 components
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    // UVs: Uint8, 2 components, normalized to [0,1] — maps into axisColor4.png texture
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2, true));

    // Indices
    if (indices.length > 0) {
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    }

    this.mesh = new THREE.Mesh(geometry, this.material);

    // APK: mesh.scale.set(resolution), mesh.position.set(origin)
    this.mesh.scale.set(resolution, resolution, resolution);
    this.mesh.position.set(origin[0], origin[1], origin[2]);
    this.mesh.frustumCulled = false;
    geometry.computeBoundingBox();
    this.mesh.updateMatrixWorld(true);
    this.bounds = geometry.boundingBox?.clone().applyMatrix4(this.mesh.matrixWorld) ?? null;

    this.scene.add(this.mesh);
  }

  clear(): void {
    this.bounds = null;
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
  }

  getBounds(): THREE.Box3 | null { return this.bounds?.clone() ?? null; }

  destroy(): void {
    this.clear();
    this.material.dispose();
    this.worker?.terminate();
    if (this.throttleTimer) clearTimeout(this.throttleTimer);
  }
}
