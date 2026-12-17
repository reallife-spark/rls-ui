import assert from 'node:assert/strict';
import test from 'node:test';

import { cameraPlaneDelta, MAX_ORBIT_X, orbitFromDelta, project, rebuildGraphData } from '../src/data/graph-data.ts';
import { state, type Camera, type GraphNode } from '../src/state.ts';

const defaultCam: Camera = { x: 0, y: 0, zoom: 1, rotX: 0.35, rotY: 0.45 };

function restore(): void {
  state.cam = { ...defaultCam };
  state.graphMode = '2d';
}

test('orbitFromDelta maps horizontal drag to rotY and vertical drag to rotX', () => {
  const orbit = orbitFromDelta(defaultCam, 100, -50);
  assert.ok(Math.abs(orbit.rotY - 1.05) < 1e-9);
  assert.ok(Math.abs(orbit.rotX - 0.05) < 1e-9);
});

test('orbitFromDelta clamps vertical rotation and wraps horizontal rotation', () => {
  assert.equal(orbitFromDelta(defaultCam, 0, -1000).rotX, -MAX_ORBIT_X);
  assert.equal(orbitFromDelta(defaultCam, 0, 1000).rotX, MAX_ORBIT_X);
  const wrapped = orbitFromDelta({ ...defaultCam, rotY: Math.PI - 0.01 }, 100, 0).rotY;
  assert.ok(wrapped < 0, `expected wrap to negative angle, got ${wrapped}`);
});

test('cameraPlaneDelta is the inverse of the linearized 3D projection', () => {
  restore();
  state.cam = { ...defaultCam };
  state.graphMode = '3d';
  const node: GraphNode = {
    id: 0, label: 'a.md', path: 'a.md', group: 'md', color: '#fff',
    x: 120, y: -40, z: 55, vx: 0, vy: 0, vz: 0,
  };
  const before = project(node);
  const delta = cameraPlaneDelta(20, 10, state.cam, before.depth);
  const moved: GraphNode = {
    ...node, x: node.x + delta.x, y: node.y + delta.y, z: node.z + delta.z,
  };
  const after = project(moved);
  assert.ok(Math.abs(after.x - before.x - 20) < 2, `screen x delta ${after.x - before.x}`);
  assert.ok(Math.abs(after.y - before.y - 10) < 2, `screen y delta ${after.y - before.y}`);
  restore();
});

test('camera math helpers do not mutate the camera', () => {
  const cam = { ...defaultCam };
  orbitFromDelta(cam, 80, 60);
  cameraPlaneDelta(12, 8, cam, 0);
  assert.deepEqual(cam, defaultCam);
});

test('a live graph refresh clears active orbit drag state', () => {
  restore();
  state.dragOrbit = { pointerId: 2, x: 30, y: 40 };
  state.dragPointerId = 2;
  rebuildGraphData('home', []);
  assert.equal(state.dragOrbit, null);
  assert.equal(state.dragPointerId, null);
  restore();
});
