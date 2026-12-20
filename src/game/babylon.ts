// Tree-shaken Babylon.js ES6 subpath adapter — imports ONLY the 45 symbols + required scene components
// used by Battlefield: Iron Horizon (eliminates ~2.5+ MB of unused XR/Physics/Gizmos/AudioV2/FlowGraph/Navigation code!).

// Required Babylon ES6 side-effect registrations
import '@babylonjs/core/Animations/animatable';
import '@babylonjs/core/Culling/ray';
import '@babylonjs/core/Engines/Extensions/engine.alpha';
import '@babylonjs/core/Engines/Extensions/engine.cubeTexture';
import '@babylonjs/core/Engines/Extensions/engine.dynamicTexture';
import '@babylonjs/core/Engines/Extensions/engine.rawTexture';
import '@babylonjs/core/Engines/Extensions/engine.renderTarget';
import '@babylonjs/core/Engines/Extensions/engine.renderTargetCube';
import '@babylonjs/core/Engines/Extensions/engine.uniformBuffer';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent';
import '@babylonjs/core/Loading/loadingScreen';
import '@babylonjs/core/Materials/Textures/Loaders/envTextureLoader';
import '@babylonjs/core/Materials/Textures/Loaders/hdrTextureLoader';
import '@babylonjs/core/Meshes/thinInstanceMesh';
import '@babylonjs/core/Misc/dds';
import '@babylonjs/core/Particles/particleSystemComponent';
import '@babylonjs/core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent';

export { AnimationGroup } from '@babylonjs/core/Animations/animationGroup';
export { AssetContainer } from '@babylonjs/core/assetContainer';
export { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
export { Camera } from '@babylonjs/core/Cameras/camera';
export { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
export { Ray } from '@babylonjs/core/Culling/ray.core';
export { Constants } from '@babylonjs/core/Engines/constants';
export { Engine } from '@babylonjs/core/Engines/engine';
export { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation';
export { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
export { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
export { PointLight } from '@babylonjs/core/Lights/pointLight';
export { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
export { SceneLoader } from '@babylonjs/core/Loading/sceneLoader';
export { ColorCurves } from '@babylonjs/core/Materials/colorCurves';
export { Effect } from '@babylonjs/core/Materials/effect';
export { FresnelParameters } from '@babylonjs/core/Materials/fresnelParameters';
export { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration';
export { Material } from '@babylonjs/core/Materials/material';
export { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
export { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
export { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
export { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
export { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import type { DynamicTexture as DynamicTextureType } from '@babylonjs/core/Materials/Textures/dynamicTexture';
export { HDRCubeTexture } from '@babylonjs/core/Materials/Textures/hdrCubeTexture';
export { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
export { Texture } from '@babylonjs/core/Materials/Textures/texture';
export { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
export { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
export { Matrix, Quaternion, Vector3, Vector4 } from '@babylonjs/core/Maths/math.vector';
export { Viewport } from '@babylonjs/core/Maths/math.viewport';
export { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
export { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh';
export { Mesh } from '@babylonjs/core/Meshes/mesh';
export { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
export { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder';
export { TransformNode } from '@babylonjs/core/Meshes/transformNode';
export { Node } from '@babylonjs/core/node';
export { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
export { PostProcess } from '@babylonjs/core/PostProcesses/postProcess';
export { DefaultRenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline';
export { Scene } from '@babylonjs/core/scene';

/** Narrowed 2D canvas context accessor for Babylon DynamicTexture (single typed boundary instead of scattered casts). */
export function getCanvas2DContext(tex: DynamicTextureType): CanvasRenderingContext2D {
  return tex.getContext() as unknown as CanvasRenderingContext2D;
}
