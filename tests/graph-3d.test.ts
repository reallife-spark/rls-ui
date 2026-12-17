import assert from 'node:assert/strict';
import test from 'node:test';

import {
  advanceSpatialTransition, applyStarmapFixture, beginSpatialTransition, fit3DTarget, physicsStep, project,
} from '../src/data/graph-data.ts';
import { state, type Camera } from '../src/state.ts';

const defaultCam: Camera = { x: 0, y: 0, zoom: 1, rotX: 0.35, rotY: 0.45 };

function reset(mode: '2d' | '3d'): void {
  state.cam = { ...defaultCam };
  state.graphMode = mode;
  state.dragNode = null;
}

function zSpread(): number {
  const values = state.nodes.map(node => node.z);
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length);
  return Math.sqrt(variance);
}

test('3D seeds a spatial shell instead of a tilted flat ring', () => {
  reset('3d');
  applyStarmapFixture(60);
  assert.ok(zSpread() > 40, `z spread ${zSpread()}`);
  const positive = state.nodes.filter(node => node.z > 0).length;
  const negative = state.nodes.filter(node => node.z < 0).length;
  assert.ok(positive > 5 && negative > 5, `${positive}/${negative}`);
});

test('2D keeps the flat ring seed', () => {
  reset('2d');
  applyStarmapFixture(60);
  assert.ok(zSpread() < 60);
});

test('3D physics moves depth while 2D physics leaves z untouched', () => {
  reset('3d');
  applyStarmapFixture(40);
  const before = state.nodes.map(node => node.z);
  for (let i = 0; i < 4; i += 1) physicsStep();
  const moved = state.nodes.filter((node, index) => Math.abs(node.z - before[index]) > 1e-6).length;
  assert.ok(moved > 0, '3D physics must update z');

  reset('2d');
  applyStarmapFixture(40);
  const flatBefore = state.nodes.map(node => node.z);
  for (let i = 0; i < 4; i += 1) physicsStep();
  assert.deepEqual(state.nodes.map(node => node.z), flatBefore);
});

test('fit3DTarget fills most of the viewport with the projected volume', () => {
  reset('3d');
  applyStarmapFixture(80);
  const width = 800;
  const height = 600;
  state.cam = { ...state.cam, ...fit3DTarget(width, height) };
  const points = state.nodes.map(project);
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  assert.ok(spanX > width * 0.5 && spanX <= width, `spanX ${spanX}`);
  assert.ok(spanY > height * 0.5 && spanY <= height, `spanY ${spanY}`);
});

test('the spatial transition eases from the 2D layout and ends', () => {
  reset('2d');
  applyStarmapFixture(30);
  const previous = state.nodes.map(node => ({ x: node.x, y: node.y, z: node.z }));
  state.graphMode = '3d';
  applyStarmapFixture(30);
  beginSpatialTransition(previous);
  assert.deepEqual(state.nodes.map(node => [node.x, node.y, node.z]), previous.map(node => [node.x, node.y, node.z]));
  assert.equal(advanceSpatialTransition(200), true);
  assert.equal(advanceSpatialTransition(1000), false);
  assert.ok(zSpread() > 40);
});
