declare module "demucs-web" {
  export const CONSTANTS: {
    SAMPLE_RATE: number;
    FFT_SIZE: number;
    HOP_SIZE: number;
    TRAINING_SAMPLES: number;
    MODEL_SPEC_BINS: number;
    MODEL_SPEC_FRAMES: number;
    SEGMENT_OVERLAP: number;
    TRACKS: string[];
    DEFAULT_MODEL_URL: string;
  };

  export interface DemucsStem {
    left: Float32Array;
    right: Float32Array;
  }

  export interface DemucsSeparationResult {
    drums: DemucsStem;
    bass: DemucsStem;
    other: DemucsStem;
    vocals: DemucsStem;
  }

  export class DemucsProcessor {
    constructor(options?: {
      ort?: unknown;
      modelPath?: string;
      sessionOptions?: Record<string, unknown>;
      onProgress?: (info: { progress: number; currentSegment: number; totalSegments: number }) => void;
      onLog?: (tag: string, message: string) => void;
      onDownloadProgress?: (loaded: number, total: number) => void;
    });
    loadModel(modelPathOrBuffer?: string | ArrayBuffer): Promise<unknown>;
    separate(leftChannel: Float32Array, rightChannel: Float32Array): Promise<DemucsSeparationResult>;
  }
}

declare module "onnxruntime-web" {
  export const env: {
    wasm: {
      wasmPaths?: string | Record<string, string>;
      numThreads?: number;
      simd?: boolean;
      proxy?: boolean;
    };
    webgpu?: Record<string, unknown>;
  };
  export class Tensor {
    constructor(type: string, data: Float32Array | Int32Array | Uint8Array, dims: number[]);
    readonly dims: readonly number[];
    readonly data: Float32Array;
  }
  export const InferenceSession: {
    create(
      uriOrBuffer: string | ArrayBuffer | Uint8Array,
      options?: Record<string, unknown>,
    ): Promise<unknown>;
  };
}

