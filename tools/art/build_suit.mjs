// Convert the pinned CC0 suit to the game's offline texture decoder and author interaction clips.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeshoptDecoder } from '../../game/node_modules/meshoptimizer/meshopt_decoder.mjs';

const [source, output, digest, ktx, toktx] = process.argv.slice(2);
const input = readFileSync(source);
if (createHash('sha256').update(input).digest('hex') !== digest) {
  throw Error('Pinned suit input hash mismatch');
}
const jsonSize = input.readUInt32LE(12);
const doc = JSON.parse(input.subarray(20, 20 + jsonSize));
const binary = input.subarray(28 + jsonSize);
const rawViews = [];
await MeshoptDecoder.ready;
for (const view of doc.bufferViews) {
  const packed = view.extensions?.EXT_meshopt_compression;
  if (packed) {
    const bytes = Buffer.alloc(view.byteLength);
    const start = packed.byteOffset ?? 0;
    MeshoptDecoder.decodeGltfBuffer(bytes, packed.count, packed.byteStride,
      binary.subarray(start, start + packed.byteLength), packed.mode, packed.filter);
    rawViews.push(bytes);
    delete view.extensions;
  } else {
    const start = view.byteOffset ?? 0;
    rawViews.push(binary.subarray(start, start + view.byteLength));
  }
}
doc.extensionsUsed = doc.extensionsUsed.filter(name => name !== 'EXT_meshopt_compression');
doc.extensionsRequired = doc.extensionsRequired.filter(name => name !== 'EXT_meshopt_compression');

// Re-encode just the source ETC1S colour map as UASTC sRGB. The local Babylon decoder handles
// UASTC normal, metal/roughness and colour without the larger general-purpose transcoder.
const temp = mkdtempSync(join(tmpdir(), 'p235-suit-'));
try {
  for (const { bufferView } of doc.images) {
    const map = rawViews[bufferView];
    if (map.readUInt32LE(44) !== 1) continue;
    const packed = join(temp, 'source.ktx2');
    const png = join(temp, 'diffuse.png');
    const converted = join(temp, 'color.ktx2');
    writeFileSync(packed, map);
    execFileSync(ktx, ['extract', '--transcode', 'rgba8', packed, png]);
    execFileSync(toktx, ['--t2', '--encode', 'uastc', '--uastc_quality', '1',
      '--threads', '1', '--zcmp', '7', '--genmipmap', '--assign_oetf', 'srgb', converted, png]);
    rawViews[bufferView] = readFileSync(converted);
  }
} finally {
  rmSync(temp, { recursive: true });
}

const bone = name => {
  const index = doc.nodes.findIndex(node => node.name === name);
  if (index < 0) throw Error('Suit joint not found: ' + name);
  return index;
};
// Model uses +Z forward, with the supporting hand aligned to the scanner's local grip.
const sockets = {
  head: ['head', [.15, .085, .075], [-.35, 0, 0]],
  chest: ['chest', [0, .07, .17], [0, 0, 0]],
  back: ['chest', [0, -.10, -.41], [0, Math.PI, 0]],
  hand_l: ['hand_L', [0, .04, .025], [0, 0, 0]],
  hand_r: ['hand_R', [0, .077, .027], [Math.PI * .64, 0, Math.PI]],
  wrist: ['forearm_L', [0, .23, -.07], [Math.PI / 2, 0, 0]],
  belt: ['hips', [-.22, -.06, .02], [.1, .75, 0]],
  legs: ['thigh_R', [.07, .10, 0], [0, 0, 0]],
  feet: ['foot_R', [0, .04, 0], [0, 0, 0]],
};
function multiply(a, b) {
  const [x,y,z,w] = a, [X,Y,Z,W] = b;
  return [w*X+x*W+y*Z-z*Y, w*Y-x*Z+y*W+z*X, w*Z+x*Y-y*X+z*W, w*W-x*X-y*Y-z*Z];
}
function rotate(axis, angle) {
  const q = [0, 0, 0, Math.cos(angle / 2)];
  q[axis] = Math.sin(angle / 2);
  return q;
}
for (const [name, [joint, translation, [x,y,z]]] of Object.entries(sockets)) {
  const parent = doc.nodes[bone(joint)];
  (parent.children ??= []).push(doc.nodes.length);
  doc.nodes.push({name: 'socket_' + name, translation, rotation: multiply(multiply(rotate(1,y),rotate(0,x)),rotate(2,z))});
}
function floatAccessor(values, type, count, limits={}) {
  const bytes = Buffer.alloc(4 * values.length);
  values.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  const bufferView = doc.bufferViews.push({ byteLength: bytes.length }) - 1;
  rawViews.push(bytes);
  return doc.accessors.push({ bufferView, componentType: 5126, count, type, ...limits }) - 1;
}
function firstRotation(index) {
  const idle = doc.animations.find(animation => animation.name === 'idle');
  const channel = idle.channels.find(item => item.target.node === index && item.target.path === 'rotation');
  if (!channel) return doc.nodes[index].rotation ?? [0,0,0,1];
  const accessor = doc.accessors[idle.samplers[channel.sampler].output];
  const bytes = rawViews[accessor.bufferView], offset = accessor.byteOffset ?? 0;
  return Array.from({length:4}, (_, i) => {
    if (accessor.componentType === 5126) return bytes.readFloatLE(offset + i*4);
    if (accessor.componentType === 5122) return Math.max(-1, bytes.readInt16LE(offset + i*2)/32767);
    throw Error('Unsupported rotation encoding');
  });
}
function accessorSample(accessorId, index) {
  const accessor = doc.accessors[accessorId];
  const view = doc.bufferViews[accessor.bufferView];
  const count = {SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[accessor.type];
  const width = {5121:1,5122:2,5123:2,5125:4,5126:4}[accessor.componentType];
  const offset=(accessor.byteOffset ?? 0)+index*(view.byteStride ?? (count*width));
  const buffer=rawViews[accessor.bufferView];
  return Array.from({length:count},(_,i)=>{
    const cursor=offset+i*width;
    switch(accessor.componentType){
      case 5121: return buffer.readUInt8(cursor)/(accessor.normalized?255:1);
      case 5122: return Math.max(-1,buffer.readInt16LE(cursor)/32767);
      case 5123: return buffer.readUInt16LE(cursor)/(accessor.normalized?65535:1);
      case 5125: return buffer.readUInt32LE(cursor);
      case 5126: return buffer.readFloatLE(cursor);
      default: throw Error('Unsupported suit accessor');
    }
  });
}

function parentsOf(index) {
  const ancestry=[];
  for(let node=index;node>=0;node=doc.nodes.findIndex(parent=>parent.children?.includes(node))){
    ancestry.push(node);
  }
  return ancestry;
}
function openArmStance(){
  // Convert a small outward rotation about the suit's forward axis into each shoulder frame.
  for(const side of ['L','R']){
    const id=bone('upperarm_'+side);
    const rest=parentsOf(id).reverse().reduce((q,node)=>multiply(q,firstRotation(node)),[0,0,0,1]);
    const inverse=[-rest[0],-rest[1],-rest[2],rest[3]];
    const axis=multiply(multiply(inverse,[0,0,1,0]),rest);
    const angle=side==='L'?.10:-.10;
    const adjustment=[...axis.slice(0,3).map(v=>v*Math.sin(angle/2)),Math.cos(angle/2)];
    for(const animation of doc.animations){
      const channel=animation.channels.find(c=>c.target.node===id&&c.target.path==='rotation');
      if(!channel)continue;
      const sampler=animation.samplers[channel.sampler], samples=doc.accessors[sampler.output].count;
      const values=Array.from({length:samples},(_,i)=>multiply(accessorSample(sampler.output,i),adjustment));
      sampler.output=floatAccessor(values.flat(), 'VEC4', samples);
    }
  }
}
openArmStance();

// Curl the pressure-glove joints in every source clip. The palm and wrist sockets stay fixed.
for(const animation of doc.animations){
  for(const channel of animation.channels){
    const finger=/^(thumb|index|middle|ring|pinky)_(0[123])_([LR])$/.exec(doc.nodes[channel.target.node].name);
    if(!finger||channel.target.path!=='rotation')continue;
    const [,digit,segment,side]=finger;
    const joint=Number(segment)-1;
    const thumb=digit==='thumb';
    const curl=thumb?[-.36,.44,.42][joint]:[-1.36,-1.03,-.60][joint];
    const angle=thumb&&joint>0&&side==='R'?-curl:curl;
    const adjustment=rotate(thumb&&joint>0?2:0,angle);
    const sampler=animation.samplers[channel.sampler];
    const count=doc.accessors[sampler.output].count;
    const values=Array.from({length:count},(_,i)=>multiply(accessorSample(sampler.output,i),adjustment));
    sampler.output=floatAccessor(values.flat(),'VEC4',count);
  }
}

const walk=doc.animations.find(animation=>animation.name==='walk');
const run=structuredClone(walk);
run.name='run';
for(const channel of run.channels){
  const joint=doc.nodes[channel.target.node].name;
  if(channel.target.path!=='rotation'||!/^(thigh|calf|upperarm|forearm)_[LR]$/.test(joint))continue;
  const sampler=run.samplers[channel.sampler],count=doc.accessors[sampler.output].count;
  const rest=firstRotation(channel.target.node);
  const keys=Array.from({length:count},(_,i)=>{
    const v=accessorSample(sampler.output,i);
    const sign=v.reduce((sum,value,j)=>sum+value*rest[j],0)<0?-1:1;
    const pushed=v.map((value,j)=>value*sign*1.24-rest[j]*.24);
    return pushed.map(value=>value/Math.hypot(...pushed));
  });
  sampler.output=floatAccessor(keys.flat(),'VEC4',count);
}
doc.animations.push(run);

// The view arms reuse the suit's gloves, UVs, joints and buffers. Keep the head, torso
// and backpack out of the first-person camera while preserving both attachment sockets.
const suitNode=doc.nodes[bone('astronaut')];
const primitive=doc.meshes[suitNode.mesh].primitives[0];
const {JOINTS_0,WEIGHTS_0}=primitive.attributes;
const armBones=new Set(['forearm_L','forearm_R'].map(bone));
const inView=doc.skins[suitNode.skin].joints.map(joint=>parentsOf(joint).some(node=>armBones.has(node)));
const onArm=Array.from({length:doc.accessors[JOINTS_0].count},(_,i)=>{
  const joints=accessorSample(JOINTS_0,i), weights=accessorSample(WEIGHTS_0,i);
  const armWeight=joints.reduce((sum,joint,index)=>sum+(inView[joint]?weights[index]:0),0);
  return armWeight>.48;
});
const retained=[];
for(let i=0;i<doc.accessors[primitive.indices].count;i+=3){
  const face=[0,1,2].map(delta=>accessorSample(primitive.indices,i+delta)[0]);
  if(face.filter(index=>onArm[index]).length>=2)retained.push(...face);
}
const arms=Buffer.alloc(retained.length*4);
retained.forEach((index,i)=>arms.writeUInt32LE(index,i*4));
const armView=doc.bufferViews.push({byteLength:arms.length,target:34963})-1;
rawViews.push(arms);
const armIndices=doc.accessors.push({bufferView:armView,componentType:5125,count:retained.length,type:'SCALAR'})-1;
const armMesh=doc.meshes.push({name:'astronaut_view_arms',primitives:[{...primitive,indices:armIndices}]})-1;
const armNode=doc.nodes.push({name:'astronaut_view_arms',mesh:armMesh,skin:suitNode.skin})-1;
doc.nodes[bone('skeleton')].children.push(armNode);

// Local joint deltas from the source idle pose, three to four keys per authored action.
// Angles are radians. Player translation is owned by the existing game movement system.
function clip(name, times, poses) {
  const input = floatAccessor(times, 'SCALAR', times.length, {min:[0], max:[times.at(-1)]});
  const channels = [], samplers = [];
  for (const [joint, [axis, ...angles]] of Object.entries(poses)) {
    const node = bone(joint), rest = firstRotation(node);
    const output = floatAccessor(angles.flatMap(a => multiply(rest, rotate(axis,a))), 'VEC4', times.length);
    channels.push({sampler:samplers.length, target:{node, path:'rotation'}});
    samplers.push({input,output,interpolation:'LINEAR'});
  }
  doc.animations.push({name,channels,samplers});
}
clip('turn',[0,.20,.42],{ hips:[1,0,-.12,0], thigh_L:[0,0,.23,0], calf_L:[0,0,-.25,0] });
clip('jump',[0,.13,.29],{thigh_L:[0,-.12,.59,.20],thigh_R:[0,-.10,.55,.28],calf_L:[0,.13,-.69,-.24],calf_R:[0,.12,-.57,-.28],spine:[0,-.12,.12,.07]});
clip('air',[0,.32,.65],{thigh_L:[0,.20,.36,.20],thigh_R:[0,-.02,.12,-.02],calf_L:[0,-.34,-.54,-.34],calf_R:[0,-.23,-.44,-.23]});
clip('land',[0,.15,.36],{ thigh_L:[0,.22,.52,0],thigh_R:[0,.22,.52,0],calf_L:[0,-.23,-.74,0],calf_R:[0,-.23,-.74,0],spine:[0,.06,-.20,0] });
// Positive rotation about these arm joints lifts the equipment in front of the suit.
clip('scan',[0,.15,.30,.68],{
  upperarm_R:[0,0,.52,.69,.69],forearm_R:[0,0,.67,.89,.89],head:[0,0,-.08,-.18,-.18],
});
clip('terminal',[0,.18,.35,.68],{
  upperarm_L:[0,0,.72,.96,.96],forearm_L:[0,0,.78,1.05,1.05],head:[0,0,-.13,-.26,-.26],
});

let offset = 0;
const chunks = rawViews.flatMap((bytes, i) => {
  const padding = Buffer.alloc((4 - bytes.length % 4) % 4);
  Object.assign(doc.bufferViews[i], {buffer:0, byteOffset:offset, byteLength:bytes.length});
  offset += bytes.length + padding.length;
  return [bytes,padding];
});
doc.buffers = [{byteLength:offset}];
const description = Buffer.from(JSON.stringify(doc));
const pad = Buffer.alloc((4 - description.length % 4) % 4, 32);
const header = Buffer.alloc(20);
header.write('glTF');
header.writeUInt32LE(2,4);
header.writeUInt32LE(28 + description.length + pad.length + offset,8);
header.writeUInt32LE(description.length + pad.length,12);
header.write('JSON',16);
const body = Buffer.alloc(8);
body.writeUInt32LE(offset);
body.write('BIN\0',4);
writeFileSync(output, Buffer.concat([header,description,pad,body,...chunks]));
