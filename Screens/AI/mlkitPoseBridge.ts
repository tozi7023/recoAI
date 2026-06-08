import { NativeModules } from 'react-native';
import type { CourtCalibration, PoseSnapshot } from './badmintonAiEvaluator';

type NativePoseLandmark = {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
};

type NativePoseFrame = {
  ts: number;
  width: number;
  height: number;
  detected: boolean;
  landmarks: Record<string, NativePoseLandmark>;
};

const { MLKitPoseModule } = NativeModules;

const LANDMARK_MAP: Record<string, string> = {
  nose: 'nose',
  leftEyeInner: 'left_eye_inner',
  leftEye: 'left_eye',
  leftEyeOuter: 'left_eye_outer',
  rightEyeInner: 'right_eye_inner',
  rightEye: 'right_eye',
  rightEyeOuter: 'right_eye_outer',
  leftEar: 'left_ear',
  rightEar: 'right_ear',
  leftMouth: 'left_mouth',
  rightMouth: 'right_mouth',
  leftShoulder: 'left_shoulder',
  rightShoulder: 'right_shoulder',
  leftElbow: 'left_elbow',
  rightElbow: 'right_elbow',
  leftWrist: 'left_wrist',
  rightWrist: 'right_wrist',
  leftHip: 'left_hip',
  rightHip: 'right_hip',
  leftKnee: 'left_knee',
  rightKnee: 'right_knee',
  leftAnkle: 'left_ankle',
  rightAnkle: 'right_ankle',
  leftHeel: 'left_heel',
  rightHeel: 'right_heel',
  leftFootIndex: 'left_foot_index',
  rightFootIndex: 'right_foot_index',
};

function normalizeLandmarks(frame: NativePoseFrame) {
  const width = Math.max(1, frame.width);
  const height = Math.max(1, frame.height);
  const normalized: PoseSnapshot['landmarks'] = {};

  Object.entries(frame.landmarks ?? {}).forEach(([nativeKey, point]) => {
    const key = LANDMARK_MAP[nativeKey] ?? nativeKey;
    normalized[key] = {
      x: point.x / width,
      y: point.y / height,
      visibility: point.visibility ?? 0,
    };
  });

  return normalized;
}

export async function analyzePoseVideoToSnapshots(params: {
  videoPath: string;
  startedAt: number;
  court: CourtCalibration;
  intervalMs?: number;
  maxFrames?: number;
}): Promise<PoseSnapshot[]> {
  if (!MLKitPoseModule?.analyzeVideo) {
    return [];
  }

  const cleanPath = params.videoPath.replace('file://', '');
  const frames: NativePoseFrame[] = await MLKitPoseModule.analyzeVideo(
    cleanPath,
    params.intervalMs ?? 700,
    params.maxFrames ?? 80,
  );

  return (frames ?? [])
    .filter((frame) => frame.detected)
    .map((frame) => ({
      ts: params.startedAt + frame.ts,
      court: params.court,
      landmarks: normalizeLandmarks(frame),
    }));
}
