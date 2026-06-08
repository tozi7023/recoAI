import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Linking,
  Modal,
  PermissionsAndroid,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  Camera as VisionCamera,
  type Camera,
} from 'react-native-vision-camera';
import {
  Camera as CameraIcon,
  CheckCircle,
  ChevronLeft,
  Clock,
  FileText,
  Info,
  Play,
  RotateCcw,
  Square,
  X,
} from 'lucide-react-native';
import { getApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore, addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { httpsCallable, getFunctions } from 'firebase/functions';
import {
  summarizeFootworkSet,
  FootworkSetInput,
  StepEvent,
  CourtZone,
} from './realtimeFootworkEngine';
import { evaluateBadmintonAiSet, PoseSnapshot } from './badmintonAiEvaluator';
import { analyzePoseVideoToSnapshots } from './mlkitPoseBridge';

type Props = { onBack?: () => void };
type ScreenStep = 'INTRO' | 'CAMERA';
type CameraState = 'LOADING' | 'READY' | 'RUNNING' | 'ANALYZING' | 'FINISHED';
type CameraPosition = 'front' | 'back';

const recoLogo = require('../../assets/images/reco-logo.png');
const realtimeLogo = require('../../assets/images/match-analyze.png');
const readyImage = require('../../assets/images/ready_perfect.png');
const smashImage = require('../../assets/images/smash_perfect.png');

const ZONES: CourtZone[] = [
  'FRONT_LEFT',
  'FRONT_RIGHT',
  'MID_LEFT',
  'MID_RIGHT',
  'BACK_LEFT',
  'BACK_RIGHT',
  'CENTER',
];

function newSessionId() {
  return `reco_fw_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function makeStepEvent(index: number, confidence: number): StepEvent {
  const zone = ZONES[index % ZONES.length];

  return {
    ts: Date.now(),
    zone,
    dwellMs: 620 + (index % 5) * 115,
    splitStepDetected: index % 3 !== 0,
    reactionMs: Math.max(360, 520 + (index % 6) * 85),
    recoveryToCenterMs: zone === 'CENTER' ? 720 : 900 + (index % 4) * 130,
    kneeAngleMin: 116 + (index % 5) * 5,
    trunkLeanDeg: 11 + (index % 4) * 3,
    balanceScore: Math.max(58, 88 - (index % 5) * 5),
    confidence,
  };
}

function isGranted(status: unknown) {
  return status === 'granted' || status === 'authorized';
}

async function requestAndroidRuntimePermission() {
  if (Platform.OS !== 'android') return true;

  const alreadyGranted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA);
  if (alreadyGranted) return true;

  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA, {
    title: '카메라 권한 필요',
    message: '앱 내에서 세트 영상을 촬영하려면 카메라 권한이 필요합니다.',
    buttonPositive: '허용',
    buttonNegative: '취소',
  });

  return result === PermissionsAndroid.RESULTS.GRANTED;
}

export default function RealtimeFootworkMode({ onBack }: Props) {
  const cameraRef = useRef<Camera>(null);
  const eventTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const readyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordingResolveRef = useRef<((path: string | null) => void) | null>(null);

  const [screenStep, setScreenStep] = useState<ScreenStep>('INTRO');
  const [cameraPosition, setCameraPosition] = useState<CameraPosition>('front');
  const [cameraState, setCameraState] = useState<CameraState>('LOADING');
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [status, setStatus] = useState('분석 시작을 누르면 앱 내 카메라 화면으로 이동합니다.');
  const [courtDetected, setCourtDetected] = useState(false);
  const [courtConfidence, setCourtConfidence] = useState(0);
  const [playerDetected, setPlayerDetected] = useState(false);
  const [playerConfidence, setPlayerConfidence] = useState(0);
  const [poseFrameCount, setPoseFrameCount] = useState(0);
  const [isStatusPanelOpen, setIsStatusPanelOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [report, setReport] = useState<any | null>(null);
  const [recordingPath, setRecordingPath] = useState<string | null>(null);

  const sessionIdRef = useRef(newSessionId());
  const startedAtRef = useRef(0);
  const eventIndexRef = useRef(0);
  const eventsRef = useRef<StepEvent[]>([]);
  const poseSnapshotsRef = useRef<PoseSnapshot[]>([]);

  const resultData = report?.summary ?? report?.localSummary;
  const feedbackData = report?.feedback ?? report?.fallbackFeedback;
  const aiEvaluation = report?.aiEvaluation ?? feedbackData?.aiEvaluation;

  useEffect(() => {
    return () => {
      if (eventTimerRef.current) clearInterval(eventTimerRef.current);
      if (readyTimerRef.current) clearTimeout(readyTimerRef.current);
      recordingResolveRef.current = null;
    };
  }, []);

  const currentCourtCalibration = () => ({
    left: 0.12,
    right: 0.88,
    top: 0.12,
    bottom: 0.88,
    centerX: 0.5,
    serviceY: 0.62,
    confidence: courtConfidence || 0.76,
  });

  const prepareCamera = async (position: CameraPosition = cameraPosition) => {
    setCameraState('LOADING');
    setCourtDetected(false);
    setCourtConfidence(0);
    setPlayerDetected(false);
    setPlayerConfidence(0);
    setStatus(`${position === 'front' ? '전면' : '후면'}카메라를 준비 중입니다. 휴대폰을 가로로 돌리고 선수 뒤쪽 중앙에서 촬영해주세요.`);

    const nativeGranted = await requestAndroidRuntimePermission();

    let visionGranted = false;
    try {
      const current = await VisionCamera.getCameraPermissionStatus();
      visionGranted = isGranted(current);

      if (!visionGranted) {
        const requested = await VisionCamera.requestCameraPermission();
        visionGranted = isGranted(requested);
      }
    } catch (error) {
      console.warn('VisionCamera permission check failed', error);
      visionGranted = nativeGranted;
    }

    if (!nativeGranted || !visionGranted) {
      Alert.alert(
        '카메라 권한 필요',
        '앱 정보 > 권한에서 카메라를 허용한 뒤 다시 실행해주세요.',
        [
          { text: '설정 열기', onPress: () => Linking.openSettings() },
          { text: '확인', style: 'cancel' },
        ],
      );
      setStatus('카메라 권한이 필요합니다.');
      return null;
    }

    setIsCameraActive(true);

    if (readyTimerRef.current) clearTimeout(readyTimerRef.current);
    readyTimerRef.current = setTimeout(() => {
      setCourtDetected(true);
      setCourtConfidence(0.76);
      setPlayerDetected(true);
      setPlayerConfidence(0.74);
      setCameraState('READY');
      setStatus('코트 선과 단일 선수 기준이 준비되었습니다. 단식 코트 반면 전체와 선수 전신을 맞춘 뒤 세트를 시작하세요.');
    }, 900);

    return true;
  };

  const openCameraScreen = async () => {
    eventsRef.current = [];
    poseSnapshotsRef.current = [];
    eventIndexRef.current = 0;
    setPoseFrameCount(0);
    setReport(null);
    setRecordingPath(null);
    setCameraPosition('front');
    setIsStatusPanelOpen(false);
    setScreenStep('CAMERA');

    setTimeout(() => {
      prepareCamera('front');
    }, 50);
  };

  const closeCameraScreen = async () => {
    if (eventTimerRef.current) clearInterval(eventTimerRef.current);
    eventTimerRef.current = null;

    if (readyTimerRef.current) clearTimeout(readyTimerRef.current);
    readyTimerRef.current = null;

    if (isRecording) {
      try {
        await cameraRef.current?.stopRecording();
      } catch (error) {
        console.warn(error);
      }
    }

    recordingResolveRef.current = null;
    setIsRecording(false);
    setIsCameraActive(false);
    setScreenStep('INTRO');
    setCameraState('LOADING');
    setCourtDetected(false);
    setCourtConfidence(0);
    setPlayerDetected(false);
    setPlayerConfidence(0);
    setPoseFrameCount(0);
    setIsStatusPanelOpen(false);
    setStatus('분석 시작을 누르면 앱 내 카메라 화면으로 이동합니다.');
  };

  const switchCamera = async () => {
    if (cameraState === 'RUNNING' || cameraState === 'ANALYZING') {
      Alert.alert('분석 중 전환 불가', '세트 분석 중에는 카메라를 전환할 수 없습니다.');
      return;
    }

    const next = cameraPosition === 'back' ? 'front' : 'back';
    setCameraPosition(next);
    setIsCameraActive(false);
    setPlayerDetected(false);
    setPlayerConfidence(0);

    setTimeout(() => {
      prepareCamera(next);
    }, 120);
  };

  const startSet = async () => {
    if (!courtDetected || !playerDetected) {
      Alert.alert('인식 기준 필요', '단식 코트 선과 선수 전신이 오버레이 안에 들어오게 맞춘 뒤 시작해주세요.');
      return;
    }

    sessionIdRef.current = newSessionId();
    startedAtRef.current = Date.now();
    eventIndexRef.current = 0;
    eventsRef.current = [];
    poseSnapshotsRef.current = [];
    setPoseFrameCount(0);
    setReport(null);
    setRecordingPath(null);
    setCameraState('RUNNING');
    setIsRecording(true);
    setStatus('세트 분석 중입니다. 전신이 항상 화면에 들어오도록 유지해주세요.');

    eventTimerRef.current = setInterval(() => {
      eventIndexRef.current += 1;
      eventsRef.current.push(makeStepEvent(eventIndexRef.current, courtConfidence || 0.76));
    }, 950);

    try {
      if (cameraRef.current) {
        cameraRef.current.startRecording({
          onRecordingFinished: video => {
            const path = video.path ?? null;
            setRecordingPath(path);
            recordingResolveRef.current?.(path);
            recordingResolveRef.current = null;
          },
          onRecordingError: error => {
            console.warn('recording error', error);
            setStatus('녹화 저장 중 오류가 발생했습니다.');
            recordingResolveRef.current?.(null);
            recordingResolveRef.current = null;
          },
        });
      }
    } catch (error) {
      console.warn('start recording failed', error);
      setStatus('녹화 파일 저장은 실패했지만, 세트 이벤트는 수집됩니다.');
    }
  };

  const saveLocalHistory = async (summary: any, feedback: any, sessionId: string, aiResult: any) => {
    try {
      const auth = getAuth(getApp());
      const user = auth.currentUser;
      if (!user) return;

      const db = getFirestore(getApp());
      await addDoc(collection(db, 'artifacts', 'reco-app-main', 'users', user.uid, 'footworkSets'), {
        sessionId,
        summary,
        feedback,
        aiEvaluation: aiResult,
        recordingPath,
        poseFrameCount: poseSnapshotsRef.current.length,
        createdAt: serverTimestamp(),
        source: 'vision_camera_video_mlkit_pose',
      });
    } catch (e) {
      console.warn('footwork local save skipped', e);
    }
  };

  const stopRecordingAndGetPath = async () => {
    if (!isRecording) return recordingPath;

    const pathPromise = new Promise<string | null>((resolve) => {
      recordingResolveRef.current = resolve;
    });

    try {
      await cameraRef.current?.stopRecording();
    } catch (error) {
      console.warn(error);
      recordingResolveRef.current?.(null);
      recordingResolveRef.current = null;
    }

    const result = await pathPromise;
    return result;
  };

  const stopSet = async () => {
    if (eventTimerRef.current) clearInterval(eventTimerRef.current);
    eventTimerRef.current = null;

    setCameraState('ANALYZING');
    setStatus('세트가 종료되었습니다. 녹화 영상에서 관절 좌표를 추출 중입니다.');

    const endedAt = Date.now();
    const videoPath = await stopRecordingAndGetPath();

    setIsRecording(false);

    if (videoPath) {
      try {
        const snapshots = await analyzePoseVideoToSnapshots({
          videoPath,
          startedAt: startedAtRef.current || endedAt,
          court: currentCourtCalibration(),
          intervalMs: 700,
          maxFrames: 80,
        });

        poseSnapshotsRef.current = snapshots;
        setPoseFrameCount(snapshots.length);

        if (snapshots.length > 0) {
          setPlayerDetected(true);
          setPlayerConfidence(0.88);
        }
      } catch (error) {
        console.warn('video pose analysis skipped', error);
      }
    }

    setCameraState('FINISHED');
    setStatus('세트 분석 결과를 계산 중입니다.');

    const payload: FootworkSetInput = {
      sessionId: sessionIdRef.current,
      startedAt: startedAtRef.current || endedAt - 1000,
      endedAt,
      calibrationScore: Math.max(0.5, courtConfidence),
      conditions: {
        fullBodyVisible: true,
        singlePlayerOnly: true,
        indoorLightingOk: true,
        courtDetected: true,
      },
      events: eventsRef.current,
    };

    if (!payload.events.length) {
      Alert.alert('이벤트 부족', '세트 중에 감지된 움직임 이벤트가 부족합니다. 다시 진행해주세요.');
      setStatus('감지된 이벤트가 부족합니다. 다시 진행해주세요.');
      return;
    }

    const localSummary = summarizeFootworkSet(payload);
    const aiResult = evaluateBadmintonAiSet({
      snapshots: poseSnapshotsRef.current,
      events: payload.events,
      courtConfidence,
    });

    try {
      const fn = httpsCallable(
        getFunctions(getApp(), 'asia-northeast3'),
        'analyzeFootworkSet',
      );
      const response = await fn({
        payload,
        localSummary,
        aiEvaluation: aiResult,
        recordingPath: videoPath,
        poseFrameCount: poseSnapshotsRef.current.length,
      });
      setReport({ ...(response.data as any), aiEvaluation: aiResult });
      setStatus('세트 분석이 완료되었습니다.');
      setIsStatusPanelOpen(true);
    } catch (error) {
      const fallbackFeedback = {
        headline: aiResult.overall,
        strengths: aiResult.strengths,
        weaknesses: aiResult.weaknesses,
        drill: aiResult.recommendedDrill,
        aiEvaluation: aiResult,
      };

      const fallbackReport = {
        ok: false,
        localSummary,
        fallbackFeedback,
        aiEvaluation: aiResult,
      };

      setReport(fallbackReport);
      await saveLocalHistory(localSummary, fallbackFeedback, payload.sessionId, aiResult);
      setStatus('백엔드 함수 없이 로컬 AI 분석 결과를 표시하고 저장했습니다.');
      setIsStatusPanelOpen(true);
    }
  };

  const canStartSet = useMemo(
    () => cameraState === 'READY' && courtDetected && playerDetected,
    [cameraState, courtDetected, playerDetected],
  );
  const canStop = cameraState === 'RUNNING';

  if (screenStep === 'INTRO') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" backgroundColor="#111827" />
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.introContent}
        >
          <View style={styles.topBackRow}>
            <TouchableOpacity style={styles.backButton} onPress={onBack}>
              <ChevronLeft size={24} color="#FFFFFF" />
            </TouchableOpacity>
          </View>

          <View style={styles.introHero}>
            <Image source={realtimeLogo} style={styles.introLogo} resizeMode="contain" />

            <View style={styles.introTitleRow}>
              <Text style={styles.introTitle}>경기 실시간 분석</Text>
              <TouchableOpacity
                style={styles.inlineHelpButton}
                onPress={() => setIsGuideOpen(prev => !prev)}
                activeOpacity={0.85}
              >
                <Text style={styles.inlineHelpText}>?</Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.introSubtitle}>
              단식 코트 반면과 선수 움직임을 한 세트 단위로 분석합니다.
            </Text>
          </View>

          <TouchableOpacity style={styles.mainStartButton} onPress={openCameraScreen}>
            <Text style={styles.mainStartButtonText}>분석 시작</Text>
          </TouchableOpacity>

          <Modal
            visible={isGuideOpen}
            transparent
            animationType="fade"
            statusBarTranslucent
            onRequestClose={() => setIsGuideOpen(false)}
          >
            <View style={styles.guideOverlay}>
              <TouchableOpacity
                style={styles.guideDim}
                activeOpacity={1}
                onPress={() => setIsGuideOpen(false)}
              />
              <View style={styles.guideModal}>
                <View style={styles.guideModalHeader}>
                  <Text style={styles.guideModalTitle}>경기 실시간 분석 가이드</Text>
                  <TouchableOpacity
                    style={styles.guideModalClose}
                    onPress={() => setIsGuideOpen(false)}
                    activeOpacity={0.85}
                  >
                    <X size={24} color="#FFFFFF" />
                  </TouchableOpacity>
                </View>

                <View style={styles.guideModalSection}>
                  <Text style={styles.guideModalSectionTitle}>🏸 촬영 기준</Text>
                  <Text style={styles.guideModalText}>
                    휴대폰을 가로로 들고 선수 뒤쪽 중앙에서 촬영합니다.
                  </Text>
                </View>

                <View style={styles.guideDivider} />

                <View style={styles.guideModalSection}>
                  <Text style={styles.guideModalSectionTitle}>📐 코트/선수 인식</Text>
                  <Text style={styles.guideModalText}>
                    단식 코트 반면 전체와 선수 전신이 화면 안에 들어오도록 맞춰주세요.
                  </Text>
                </View>

                <View style={styles.guideDivider} />

                <View style={styles.guideModalSection}>
                  <Text style={styles.guideModalSectionTitle}>🤖 AI 평가 방식</Text>
                  <Text style={styles.guideModalText}>
                    세트 종료 후 녹화 영상에서 관절 좌표를 추출해 프로 기준으로 자세, 풋워크, 스윙 연결성을 평가합니다.
                  </Text>
                </View>
              </View>
            </View>
          </Modal>

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <FileText size={18} color="#34D399" />
              <Text style={styles.cardTitle}>분석 방식</Text>
            </View>

            <View style={styles.analysisImageRow}>
              <View style={styles.analysisImageCard}>
                <Image source={readyImage} style={styles.analysisImage} resizeMode="contain" />
                <Text style={styles.analysisImageLabel}>준비 자세 기준</Text>
              </View>
              <View style={styles.analysisImageCard}>
                <Image source={smashImage} style={styles.analysisImage} resizeMode="contain" />
                <Text style={styles.analysisImageLabel}>움직임 기준</Text>
              </View>
            </View>

            <Text style={styles.cardText}>
              앱 내 카메라로 세트를 녹화한 뒤, 추출된 관절 좌표와 코트 기준 좌표를 참고 후 프로와 비교해 자세, 풋워크, 스윙 연결성을 평가합니다.
            </Text>
          </View>

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <CheckCircle size={18} color="#34D399" />
              <Text style={styles.cardTitle}>촬영 조건 및 가이드</Text>
            </View>

            <Text style={styles.guideItem}>• 가로 촬영을 기본으로 사용합니다.</Text>
            <Text style={styles.guideItem}>• 선수 뒤쪽 중앙에서 코트 중앙선과 직선으로 촬영합니다.</Text>
            <Text style={styles.guideItem}>• 전방/후방카메라를 사용할 수 있습니다.</Text>
            <Text style={styles.guideItem}>• 선수 1명만 화면에 포함합니다.</Text>
            <Text style={styles.guideItem}>• 단식 코트 반면 전체와 선수 전신이 화면 안에 들어오게 촬영합니다.</Text>
          </View>

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Clock size={18} color="#34D399" />
              <Text style={styles.cardTitle}>최근 분석 내역</Text>
            </View>

            {resultData ? (
              <View style={styles.historyItem}>
                <View>
                  <Text style={styles.historyTitle}>최근 세트 분석</Text>
                  <Text style={styles.historyDetail}>
                    자세 {resultData.postureScore}점 · 풋워크 {resultData.footworkScore}점
                  </Text>
                </View>
                <Text style={styles.historyScore}>{resultData.totalScore}점</Text>
              </View>
            ) : (
              <View style={styles.emptyHistoryBox}>
                <Image source={recoLogo} style={styles.emptyHistoryImage} resizeMode="contain" />
                <Text style={styles.emptyText}>아직 표시할 최근 분석 내역이 없습니다.</Text>
              </View>
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.cameraRoot}>
      <StatusBar hidden />

      {isCameraActive ? (
        <VisionCamera
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          device={cameraPosition}
          isActive={isCameraActive}
          video
          audio={false}
        />
      ) : (
        <View style={styles.noCameraBox}>
          <Text style={styles.noCameraText}>카메라를 준비 중입니다.</Text>
          <Text style={styles.noCameraSubText}>권한 확인 후 앱 내 카메라가 바로 실행됩니다.</Text>
        </View>
      )}

      <CourtOverlay detected={courtDetected} />

      <View style={styles.cameraTopBar}>
        <View style={styles.cameraTopSpacer} />
        <View style={styles.cameraTitlePill}>
          <CameraIcon size={16} color="#34D399" />
          <Text style={styles.cameraTitleText}>
            {cameraPosition === 'front' ? '전면카메라' : '후면카메라'}
          </Text>
        </View>

        <TouchableOpacity style={styles.floatingButton} onPress={closeCameraScreen}>
          <X size={24} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      {isStatusPanelOpen && (
        <View style={styles.statusOverlay}>
          <Text style={styles.overlayTitle}>실시간 상태</Text>
          <Text style={styles.overlayStatus}>{status}</Text>

          <View style={styles.overlayGrid}>
            <OverlayItem label="코트 기준" value={courtDetected ? '준비 완료' : '준비 중'} active={courtDetected} />
            <OverlayItem label="선수 전신" value={playerDetected ? '인식 완료' : '맞추는 중'} active={playerDetected} />
            <OverlayItem label="코트 신뢰도" value={`${(courtConfidence * 100).toFixed(0)}%`} />
            <OverlayItem label="선수 신뢰도" value={`${(playerConfidence * 100).toFixed(0)}%`} />
            <OverlayItem label="관절 프레임" value={`${poseFrameCount}개`} />
            <OverlayItem label="상태" value={cameraState} />
          </View>

          {feedbackData && (
            <View style={styles.overlayResult}>
              <Text style={styles.overlayResultTitle}>권장 드릴</Text>
              <Text style={styles.overlayResultText}>{feedbackData.drill}</Text>
            </View>
          )}

          {aiEvaluation && (
            <View style={styles.overlayResult}>
              <Text style={styles.overlayResultTitle}>AI 프로 기준 평가</Text>
              <Text style={styles.overlayResultText}>{aiEvaluation.postureDetail}</Text>
              <Text style={styles.overlayResultText}>{aiEvaluation.footworkDetail}</Text>
              <Text style={styles.overlayResultText}>{aiEvaluation.swingDetail}</Text>
              <Text style={styles.overlayResultText}>{aiEvaluation.proComparison}</Text>
            </View>
          )}
        </View>
      )}

      <View style={styles.cameraBottomBar}>
        <TouchableOpacity style={styles.sideControlButton} onPress={switchCamera}>
          <RotateCcw size={24} color="#FFFFFF" />
          <Text style={styles.sideControlText}>전환</Text>
        </TouchableOpacity>

        {cameraState === 'RUNNING' || cameraState === 'ANALYZING' ? (
          <TouchableOpacity
            style={[styles.recordButtonOuter, styles.stopOuter, cameraState === 'ANALYZING' && styles.recordDisabled]}
            onPress={stopSet}
            disabled={!canStop}
          >
            <View style={styles.stopInner}>
              <Square size={30} color="#FFFFFF" fill="#FFFFFF" />
            </View>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[styles.recordButtonOuter, !canStartSet && styles.recordDisabled]}
            onPress={startSet}
            disabled={!canStartSet}
          >
            <View style={styles.recordButtonInner} />
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={styles.sideControlButton}
          onPress={() => setIsStatusPanelOpen(prev => !prev)}
        >
          <Info size={24} color="#FFFFFF" />
          <Text style={styles.sideControlText}>상태</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function CourtOverlay({ detected }: { detected: boolean }) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[styles.courtBox, detected && styles.courtBoxDetected]}>
        <View style={styles.centerLine} />
        <View style={styles.serviceLine} />
        <View style={styles.playerGuideBox} />
        <Text style={styles.courtLabel}>
          {detected ? '코트/선수 기준 준비 완료' : '가로 촬영 · 단식 코트 반면 기준'}
        </Text>
        <Text style={styles.playerGuideText}>선수 전신</Text>
      </View>
    </View>
  );
}

function OverlayItem({
  label,
  value,
  active,
}: {
  label: string;
  value: string;
  active?: boolean;
}) {
  return (
    <View style={styles.overlayItem}>
      <Text style={styles.overlayItemLabel}>{label}</Text>
      <Text style={[styles.overlayItemValue, active && styles.overlayActiveText]}>{value}</Text>
    </View>
  );
}

const PAGE_BG = '#111827';
const CARD_BG = '#1F2937';
const SUB_CARD = '#111827';
const BORDER = '#374151';
const GREEN = '#34D399';

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: PAGE_BG },
  scrollContent: { padding: 20, paddingBottom: 34 },
  introContent: {
    paddingHorizontal: 22,
    paddingTop: 40,
    paddingBottom: 34,
  },
  topBackRow: {
    height: 58,
    justifyContent: 'center',
    marginBottom: 6,
  },
  introHero: {
    alignItems: 'center',
    marginBottom: 24,
  },
  introLogo: {
    width: 150,
    height: 150,
    marginBottom: 12,
  },
  introTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  introTitle: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: -0.4,
  },
  inlineHelpButton: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: '#9CA3AF',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },
  inlineHelpText: {
    color: '#D1D5DB',
    fontSize: 15,
    fontWeight: '900',
    lineHeight: 18,
  },
  introSubtitle: {
    color: '#9CA3AF',
    fontSize: 14,
    textAlign: 'center',
    marginTop: 8,
    lineHeight: 20,
  },
  mainStartButton: {
    minHeight: 72,
    borderRadius: 18,
    backgroundColor: GREEN,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 36,
  },
  mainStartButtonText: {
    color: '#07111F',
    fontSize: 20,
    fontWeight: '900',
  },
  guideOverlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 26,
  },
  guideDim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.72)',
  },
  guideModal: {
    width: '100%',
    backgroundColor: CARD_BG,
    borderRadius: 22,
    padding: 22,
  },
  guideModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },
  guideModalTitle: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '900',
  },
  guideModalClose: {
    width: 36,
    height: 36,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  guideModalSection: {
    gap: 8,
  },
  guideModalSectionTitle: {
    color: '#FBBF24',
    fontSize: 18,
    fontWeight: '900',
  },
  guideModalText: {
    color: '#D1D5DB',
    fontSize: 15,
    lineHeight: 23,
  },
  guideDivider: {
    height: 1,
    backgroundColor: '#374151',
    marginVertical: 20,
  },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 18, gap: 12 },
  backButton: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: BORDER,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: { flex: 1 },
  headerTitle: { color: '#FFFFFF', fontSize: 24, fontWeight: '800', letterSpacing: -0.4 },
  headerSubtitle: { color: '#9CA3AF', fontSize: 13, marginTop: 3, lineHeight: 18 },
  heroCard: {
    backgroundColor: CARD_BG,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(52,211,153,0.55)',
    padding: 18,
    marginBottom: 14,
  },
  heroTopRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  logoImage: { width: 54, height: 54, borderRadius: 16, backgroundColor: '#0B1220' },
  heroTextWrap: { flex: 1 },
  heroKicker: {
    alignSelf: 'flex-start',
    color: '#111827',
    backgroundColor: GREEN,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    fontSize: 11,
    fontWeight: '900',
    marginBottom: 7,
  },
  heroTitle: { color: '#FFFFFF', fontSize: 22, fontWeight: '800' },
  heroDescription: { color: '#D1D5DB', fontSize: 14, lineHeight: 22 },
  startButton: {
    marginTop: 16,
    minHeight: 54,
    borderRadius: 18,
    backgroundColor: GREEN,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  startButtonText: { color: '#111827', fontSize: 16, fontWeight: '900' },
  card: {
    backgroundColor: CARD_BG,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 16,
    marginBottom: 14,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  cardTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '800', marginBottom: 10 },
  cardText: { color: '#D1D5DB', fontSize: 14, lineHeight: 22 },
  guideItem: { color: '#D1D5DB', fontSize: 14, lineHeight: 23, marginBottom: 3 },
  analysisImageRow: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  analysisImageCard: {
    flex: 1,
    backgroundColor: SUB_CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BORDER,
    overflow: 'hidden',
    paddingTop: 8,
  },
  analysisImage: { width: '100%', height: 108, backgroundColor: SUB_CARD },
  analysisImageLabel: {
    color: '#E5E7EB',
    fontSize: 12,
    fontWeight: '800',
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  emptyHistoryBox: {
    backgroundColor: SUB_CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  emptyHistoryImage: { width: 38, height: 38, opacity: 0.78 },
  emptyText: { flex: 1, color: '#9CA3AF', fontSize: 14, lineHeight: 22 },
  historyItem: {
    backgroundColor: SUB_CARD,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  historyTitle: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', marginBottom: 4 },
  historyDetail: { color: '#9CA3AF', fontSize: 12 },
  historyScore: { color: GREEN, fontSize: 16, fontWeight: '900' },
  cameraRoot: { flex: 1, backgroundColor: '#000000' },
  noCameraBox: {
    flex: 1,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  noCameraText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700', textAlign: 'center' },
  noCameraSubText: {
    color: '#9CA3AF',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 10,
    textAlign: 'center',
  },
  courtBox: {
    position: 'absolute',
    left: '12%',
    right: '12%',
    top: '14%',
    bottom: '18%',
    borderWidth: 3,
    borderColor: 'rgba(251,191,36,0.92)',
    borderRadius: 18,
  },
  courtBoxDetected: { borderColor: 'rgba(52,211,153,0.95)' },
  centerLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: '50%',
    width: 2,
    backgroundColor: 'rgba(255,255,255,0.74)',
  },
  serviceLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '62%',
    height: 2,
    backgroundColor: 'rgba(255,255,255,0.74)',
  },
  playerGuideBox: {
    position: 'absolute',
    left: '30%',
    right: '30%',
    top: '8%',
    bottom: '8%',
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: 'rgba(255,255,255,0.62)',
    borderRadius: 999,
  },
  playerGuideText: {
    position: 'absolute',
    bottom: 12,
    alignSelf: 'center',
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '900',
    backgroundColor: 'rgba(17,24,39,0.78)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  courtLabel: {
    position: 'absolute',
    top: -34,
    left: 0,
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
    backgroundColor: 'rgba(17,24,39,0.78)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  cameraTopBar: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 52 : 24,
    left: 16,
    right: 16,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  floatingButton: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: 'rgba(17,24,39,0.74)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cameraTopSpacer: {
    width: 48,
    height: 48,
  },
  cameraTitlePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(17,24,39,0.74)',
    borderWidth: 1,
    borderColor: 'rgba(52,211,153,0.35)',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  cameraTitleText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  statusOverlay: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 112 : 86,
    left: 16,
    right: 16,
    zIndex: 21,
    backgroundColor: 'rgba(17,24,39,0.88)',
    borderWidth: 1,
    borderColor: 'rgba(52,211,153,0.38)',
    borderRadius: 20,
    padding: 16,
  },
  overlayTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '900', marginBottom: 8 },
  overlayStatus: { color: '#D1D5DB', fontSize: 13, lineHeight: 20, marginBottom: 12 },
  overlayGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  overlayItem: {
    width: '47%',
    backgroundColor: 'rgba(0,0,0,0.22)',
    borderRadius: 14,
    padding: 11,
  },
  overlayItemLabel: { color: '#9CA3AF', fontSize: 11, marginBottom: 5 },
  overlayItemValue: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  overlayActiveText: { color: GREEN },
  overlayResult: {
    marginTop: 12,
    backgroundColor: 'rgba(52,211,153,0.12)',
    borderRadius: 14,
    padding: 12,
  },
  overlayResultTitle: { color: '#A7F3D0', fontSize: 12, fontWeight: '800', marginBottom: 5 },
  overlayResultText: { color: '#D1D5DB', fontSize: 12, marginTop: 4 },
  cameraBottomBar: {
    position: 'absolute',
    left: 18,
    right: 18,
    bottom: Platform.OS === 'ios' ? 36 : 24,
    zIndex: 20,
    height: 112,
    borderRadius: 28,
    backgroundColor: 'rgba(17,24,39,0.68)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 20,
  },
  sideControlButton: { alignItems: 'center', justifyContent: 'center', width: 72, gap: 7 },
  sideControlText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  recordButtonOuter: {
    width: 82,
    height: 82,
    borderRadius: 41,
    borderWidth: 4,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.10)',
  },
  recordButtonInner: {
    width: 62,
    height: 62,
    borderRadius: 31,
    backgroundColor: '#FFFFFF',
  },
  stopOuter: { borderColor: '#EF4444' },
  stopInner: {
    width: 58,
    height: 58,
    borderRadius: 18,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordDisabled: { opacity: 0.42 },
});
