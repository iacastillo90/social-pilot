import type * as FaceApi from "@vladmandic/face-api";

import type { Descriptor } from "./faces";

/*
 * Modelos de caras (@vladmandic/face-api, MIT), empaquetados con el panel: se
 * bajan de este mismo servidor la primera vez que hacen falta y corren en el
 * navegador. Ninguna imagen sale de aquí.
 */

export type FaceEngine = {
  /** Los rasgos de cada cara que se ve en el video. */
  detect: (video: HTMLVideoElement) => Promise<Descriptor[]>;
};

type Loadable = { loadFromWeightMap: (weights: FaceApi.tf.NamedTensorMap) => void };

let loading: Promise<FaceEngine> | null = null;

export function loadFaceEngine(): Promise<FaceEngine> {
  loading ??= load().catch((error: unknown) => {
    loading = null; // Una falla de red no debe dejarlo roto hasta recargar.
    throw error;
  });
  return loading;
}

async function load(): Promise<FaceEngine> {
  const [faceapi, detector, detectorBin, landmarks, landmarksBin, recognition, recognitionBin] = await Promise.all([
    import("@vladmandic/face-api"),
    import("@vladmandic/face-api/model/tiny_face_detector_model-weights_manifest.json"),
    import("@vladmandic/face-api/model/tiny_face_detector_model.bin?url"),
    import("@vladmandic/face-api/model/face_landmark_68_model-weights_manifest.json"),
    import("@vladmandic/face-api/model/face_landmark_68_model.bin?url"),
    import("@vladmandic/face-api/model/face_recognition_model-weights_manifest.json"),
    import("@vladmandic/face-api/model/face_recognition_model.bin?url"),
  ]);
  const { tf, nets } = faceapi;

  const loadNet = async (net: Loadable, manifest: { weights: unknown }[], url: string): Promise<void> => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`No se pudo cargar el modelo de caras (${res.status}).`);
    const specs = manifest.flatMap((group) => group.weights) as Parameters<typeof tf.io.decodeWeights>[1];
    net.loadFromWeightMap(tf.io.decodeWeights(await res.arrayBuffer(), specs));
  };
  await Promise.all([
    loadNet(nets.tinyFaceDetector, detector.default, detectorBin.default),
    loadNet(nets.faceLandmark68Net, landmarks.default, landmarksBin.default),
    loadNet(nets.faceRecognitionNet, recognition.default, recognitionBin.default),
  ]);

  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.6 });
  return {
    detect: async (video) => {
      const faces = await faceapi.detectAllFaces(video, options).withFaceLandmarks().withFaceDescriptors();
      return faces.map((face) => face.descriptor);
    },
  };
}
