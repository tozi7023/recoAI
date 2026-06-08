import React, { useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { httpsCallable, getFunctions } from 'firebase/functions';
import { getApp } from 'firebase/app';
import { footworkSetHtml } from './footworkSetHtml';
import {
  summarizeFootworkSet,
  FootworkSetInput,
  StepEvent,
} from './footworkSetEngine';

type Props = { onBack?: () => void };
type ScreenStep = 'INTRO' | 'ANALYSIS';
type CameraState = 'LOADING' | 'READY' | 'RUNNING' | 'FINISHED';

type WebToAppMessage =
  | { type: 'CAMERA_READY' }
  | { type: 'COURT_DETECTION_PROGRESS'; confidence: number; detail?: string }
  | { type: 'COURT_DETECTED'; confidence: number }
  | { type: 'STEP_EVENT'; event: StepEvent }
  | { type: 'SET_RUNNING'; at: number }
  | { type: 'SET_STOPPED'; at: number }
  | { type: 'ERROR'; message: string };

const rallyLogo = require('../../assets/images/rally-logo.png');
const readyImage = require('../../assets/images/ready_perfect.png');
const smashImage = require('../../assets/images/smash_perfect.png');

function newSessionId() {
  return `fw_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function FootworkSetMode({ onBack }: Props) {
  const webviewRef = useRef<WebView>(null);

  const [screenStep, setScreenStep] = useState<ScreenStep>('INTRO');
  const [cameraState, setCameraState] = useState<CameraState>('LOADING');
  const [status, setStatus] = useState('분석 시작을 누르면 후방카메라가 켜집니다.');
  const [courtDetected, setCourtDetected] = useState(false);
  const [courtConfidence, setCourtConfidence] = useState(0);
  const [report, setReport] = useState<any | null>(null);

  const startedAtRef = useRef<number>(0);
  const sessionIdRef = useRef(newSessionId());
  const eventsRef = useRef<StepEvent[]>([]);

  const resultData = report?.summary ?? report?.localSummary;
  const feedbackData = report?.feedback ?? report?.fallbackFeedback;

  const goToAnalysis = () => {
    eventsRef.current = [];
    setReport(null);
    setCourtDetected(false);
    setCourtConfidence(0);
    setCameraState('LOADING');
    setStatus('후방카메라를 준비 중입니다. 단식 코트 반면의 선을 오버레이에 맞춰주세요.');
    setScreenStep('ANALYSIS');
  };

  const leaveAnalysis = () => {
    setScreenStep('INTRO');
    setCourtDetected(false);
    setCourtConfidence(0);
    setCameraState('LOADING');
    eventsRef.current = [];
    setStatus('분석 시작을 누르면 후방카메라가 켜집니다.');
  };

  const startSet = () => {
    if (!courtDetected) {
      Alert.alert('코트 인식 필요', '코트가 인식된 뒤에만 세트를 시작할 수 있습니다.');
      return;
    }

    sessionIdRef.current = newSessionId();
    startedAtRef.current = Date.now();
    eventsRef.current = [];
    setReport(null);
    setCameraState('RUNNING');
    setStatus('세트 분석 중입니다. 전신이 항상 화면에 들어오도록 유지해주세요.');

    webviewRef.current?.injectJavaScript(
      'window.__RN_FOOTWORK_START && window.__RN_FOOTWORK_START(); true;',
    );
  };

  const stopSet = async () => {
    webviewRef.current?.injectJavaScript(
      'window.__RN_FOOTWORK_STOP && window.__RN_FOOTWORK_STOP(); true;',
    );

    const endedAt = Date.now();
    setCameraState('FINISHED');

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
      Alert.alert(
        '이벤트 부족',
        '세트 중에 감지된 이동 이벤트가 부족합니다. 카메라 위치와 조명을 다시 맞춰주세요.',
      );
      setStatus('감지된 이벤트가 부족합니다. 촬영 조건을 다시 맞춘 뒤 재시도하세요.');
      return;
    }

    const localSummary = summarizeFootworkSet(payload);

    try {
      const fn = httpsCallable(
        getFunctions(getApp(), 'asia-northeast3'),
        'analyzeFootworkSet',
      );
      const response = await fn({ payload, localSummary });
      setReport(response.data);
      setStatus('세트 분석이 완료되었습니다.');
    } catch (error) {
      console.error(error);
      setReport({
        ok: false,
        localSummary,
        fallbackFeedback: {
          headline: '로컬 요약 결과',
          strengths: localSummary.strengths,
          weaknesses: localSummary.weaknesses,
          drill: localSummary.recommendedDrill,
        },
      });
      setStatus('백엔드 연결 없이 로컬 결과를 표시했습니다.');
    }
  };

  const onWebMessage = (event: WebViewMessageEvent) => {
    try {
      const data: WebToAppMessage = JSON.parse(event.nativeEvent.data);

      if (data.type === 'CAMERA_READY') {
        setStatus('후방카메라가 켜졌습니다. 코트를 오버레이에 맞춰주세요.');
        return;
      }

      if (data.type === 'COURT_DETECTION_PROGRESS') {
        setCourtDetected(false);
        setCourtConfidence(data.confidence ?? 0);
        setStatus(data.detail || '코트 인식 중입니다.');
        return;
      }

      if (data.type === 'COURT_DETECTED') {
        setCourtDetected(true);
        setCourtConfidence(data.confidence ?? 0);
        if (cameraState !== 'RUNNING') setCameraState('READY');
        setStatus(
          `코트가 인식되었습니다. 세트 시작이 가능합니다. (신뢰도 ${(
            data.confidence * 100
          ).toFixed(0)}%)`,
        );
        return;
      }

      if (data.type === 'STEP_EVENT') {
        eventsRef.current.push(data.event);
        return;
      }

      if (data.type === 'SET_RUNNING') {
        setStatus('세트 분석이 진행 중입니다.');
        return;
      }

      if (data.type === 'SET_STOPPED') {
        setStatus('세트가 종료되었습니다. 결과를 계산 중입니다.');
        return;
      }

      if (data.type === 'ERROR') {
        setStatus(data.message);
      }
    } catch (e) {
      console.warn(e);
    }
  };

  const canStartSet = useMemo(
    () => cameraState === 'READY' && courtDetected,
    [cameraState, courtDetected],
  );
  const canStop = useMemo(() => cameraState === 'RUNNING', [cameraState]);

  if (screenStep === 'INTRO') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" backgroundColor="#081120" />
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
        >
          <View style={styles.header}>
            <TouchableOpacity style={styles.backButton} onPress={onBack}>
              <Text style={styles.backButtonText}>‹</Text>
            </TouchableOpacity>
            <View style={styles.headerTextWrap}>
              <Text style={styles.headerTitle}>경기 실시간 분석</Text>
              <Text style={styles.headerSubtitle}>
                후방카메라로 코트와 선수의 움직임을 한 세트 단위로 분석합니다.
              </Text>
            </View>
          </View>

          <View style={styles.heroCard}>
            <View style={styles.heroTopRow}>
              <Image source={rallyLogo} style={styles.logoImage} resizeMode="contain" />
              <View style={styles.heroTextWrap}>
                <Text style={styles.heroKicker}>FOOTWORK SET MODE</Text>
                <Text style={styles.heroTitle}>풋워크/자세 세트 분석</Text>
              </View>
            </View>

            <Text style={styles.heroDescription}>
              분석 시작을 누르면 카메라 화면으로 이동합니다. 코트 인식이 완료되면
              세트를 시작하고, 종료 시 종합 피드백을 확인할 수 있습니다.
            </Text>

            <TouchableOpacity style={styles.startButton} onPress={goToAnalysis}>
              <Text style={styles.startButtonText}>분석 시작</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>분석 방식</Text>
            <View style={styles.analysisImageRow}>
              <View style={styles.analysisImageCard}>
                <Image source={readyImage} style={styles.analysisImage} resizeMode="cover" />
                <Text style={styles.analysisImageLabel}>준비 자세 기준</Text>
              </View>
              <View style={styles.analysisImageCard}>
                <Image source={smashImage} style={styles.analysisImage} resizeMode="cover" />
                <Text style={styles.analysisImageLabel}>움직임 기준</Text>
              </View>
            </View>
            <Text style={styles.cardText}>
              단식 코트 반면의 선을 오버레이 기준으로 맞춘 뒤, 선수의 이동 변화를
              스텝 이벤트로 변환합니다. 전체 영상을 서버에 저장하지 않고 반응 속도,
              복귀 속도, 이동 구역, 스플릿 스텝 여부만 요약해 평가합니다.
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>촬영 조건 및 가이드</Text>
            <Text style={styles.guideItem}>• 후방카메라를 사용합니다.</Text>
            <Text style={styles.guideItem}>• 선수 1명만 화면에 포함합니다.</Text>
            <Text style={styles.guideItem}>• 전신이 항상 화면 안에 들어오게 촬영합니다.</Text>
            <Text style={styles.guideItem}>• 단식 코트 반면의 선을 오버레이에 맞춥니다.</Text>
            <Text style={styles.guideItem}>• 실내 조명을 충분히 확보합니다.</Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>최근 분석 내역</Text>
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
                <Image source={rallyLogo} style={styles.emptyHistoryImage} resizeMode="contain" />
                <Text style={styles.emptyText}>아직 표시할 최근 분석 내역이 없습니다.</Text>
              </View>
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#081120" />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        <View style={styles.header}>
          <TouchableOpacity style={styles.backButton} onPress={leaveAnalysis}>
            <Text style={styles.backButtonText}>‹</Text>
          </TouchableOpacity>
          <View style={styles.headerTextWrap}>
            <Text style={styles.headerTitle}>실시간 분석 진행</Text>
            <Text style={styles.headerSubtitle}>
              코트 인식 후 세트를 시작하고, 종료 시 피드백을 생성합니다.
            </Text>
          </View>
        </View>

        <View style={styles.previewCard}>
          <View style={styles.previewHeader}>
            <Text style={styles.previewTitle}>후방카메라</Text>
            <View
              style={[
                styles.badge,
                courtDetected ? styles.badgeSuccess : styles.badgeWarning,
              ]}
            >
              <Text style={styles.badgeText}>
                {courtDetected ? '코트 인식 완료' : '코트 인식 중'}
              </Text>
            </View>
          </View>

          <View style={styles.previewWrap}>
            <WebView
              ref={webviewRef}
              originWhitelist={['*']}
              source={{ html: footworkSetHtml }}
              javaScriptEnabled
              mediaPlaybackRequiresUserAction={false}
              allowsInlineMediaPlayback
              onMessage={onWebMessage}
              style={styles.webview}
            />
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>실시간 상태</Text>
          <Text style={styles.statusText}>{status}</Text>

          <View style={styles.statusGrid}>
            <View style={styles.statusItem}>
              <Text style={styles.statusLabel}>코트 인식</Text>
              <Text style={[styles.statusValue, courtDetected ? styles.successText : styles.warningText]}>
                {courtDetected ? '완료' : '대기'}
              </Text>
            </View>
            <View style={styles.statusItem}>
              <Text style={styles.statusLabel}>신뢰도</Text>
              <Text style={styles.statusValue}>{(courtConfidence * 100).toFixed(0)}%</Text>
            </View>
            <View style={styles.statusItem}>
              <Text style={styles.statusLabel}>이벤트 수</Text>
              <Text style={styles.statusValue}>{eventsRef.current.length}건</Text>
            </View>
            <View style={styles.statusItem}>
              <Text style={styles.statusLabel}>상태</Text>
              <Text style={styles.statusValue}>{cameraState}</Text>
            </View>
          </View>
        </View>

        <View style={styles.controlCard}>
          <View style={styles.buttonRow}>
            <TouchableOpacity
              style={[styles.actionButton, canStartSet ? styles.greenButton : styles.disabledButton]}
              disabled={!canStartSet}
              onPress={startSet}
            >
              <Text style={styles.actionText}>세트 시작</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.actionButton, canStop ? styles.redButton : styles.disabledButton]}
              disabled={!canStop}
              onPress={stopSet}
            >
              <Text style={styles.actionText}>세트 종료</Text>
            </TouchableOpacity>
          </View>
        </View>

        {resultData && (
          <View style={styles.reportCard}>
            <View style={styles.reportHeader}>
              <Text style={styles.reportTitle}>분석 결과</Text>
              <View style={styles.scoreBadge}>
                <Text style={styles.scoreBadgeText}>총점 {resultData.totalScore}</Text>
              </View>
            </View>

            {feedbackData?.headline ? (
              <Text style={styles.reportHeadline}>{feedbackData.headline}</Text>
            ) : null}

            <View style={styles.resultGrid}>
              <ResultItem label="자세 점수" value={`${resultData.postureScore}`} />
              <ResultItem label="풋워크 점수" value={`${resultData.footworkScore}`} />
              <ResultItem label="반응 평균" value={`${resultData.averageReactionMs}ms`} />
              <ResultItem label="복귀 평균" value={`${resultData.averageRecoveryMs}ms`} />
            </View>

            <Text style={styles.resultSectionTitle}>장점</Text>
            {(feedbackData?.strengths ?? []).map((item: string, idx: number) => (
              <Text key={`s-${idx}`} style={styles.resultBullet}>• {item}</Text>
            ))}

            <Text style={styles.resultSectionTitle}>보완점</Text>
            {(feedbackData?.weaknesses ?? []).map((item: string, idx: number) => (
              <Text key={`w-${idx}`} style={styles.resultBullet}>• {item}</Text>
            ))}

            <Text style={styles.resultSectionTitle}>권장 드릴</Text>
            <Text style={styles.resultBullet}>• {feedbackData?.drill}</Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ResultItem({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.resultItem}>
      <Text style={styles.resultLabel}>{label}</Text>
      <Text style={styles.resultValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#081120' },
  scrollContent: { padding: 16, paddingBottom: 28 },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 16, gap: 12 },
  backButton: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: '#172033',
    borderWidth: 1,
    borderColor: '#263246',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backButtonText: { color: '#ffffff', fontSize: 30, lineHeight: 32, fontWeight: '300' },
  headerTextWrap: { flex: 1 },
  headerTitle: { color: '#ffffff', fontSize: 24, fontWeight: '800' },
  headerSubtitle: { color: '#94a3b8', fontSize: 13, marginTop: 2, lineHeight: 18 },

  heroCard: {
    backgroundColor: '#111b2e',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#22304a',
    padding: 18,
    marginBottom: 14,
  },
  heroTopRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
  logoImage: { width: 52, height: 52, borderRadius: 14, backgroundColor: '#0f172a' },
  heroTextWrap: { flex: 1 },
  heroKicker: {
    alignSelf: 'flex-start',
    color: '#7dd3fc',
    backgroundColor: '#172a46',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 12,
    fontWeight: '800',
    marginBottom: 7,
  },
  heroTitle: { color: '#ffffff', fontSize: 22, fontWeight: '800' },
  heroDescription: { color: '#cbd5e1', fontSize: 14, lineHeight: 22 },
  startButton: {
    marginTop: 16,
    minHeight: 54,
    borderRadius: 16,
    backgroundColor: '#2563eb',
    alignItems: 'center',
    justifyContent: 'center',
  },
  startButtonText: { color: '#ffffff', fontSize: 16, fontWeight: '800' },

  card: {
    backgroundColor: '#172033',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#263246',
    padding: 16,
    marginBottom: 14,
  },
  cardTitle: { color: '#ffffff', fontSize: 17, fontWeight: '700', marginBottom: 10 },
  cardText: { color: '#dbe4f0', fontSize: 14, lineHeight: 22 },
  guideItem: { color: '#dbe4f0', fontSize: 14, lineHeight: 23, marginBottom: 3 },

  analysisImageRow: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  analysisImageCard: {
    flex: 1,
    backgroundColor: '#111b2e',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#22304a',
    overflow: 'hidden',
  },
  analysisImage: { width: '100%', height: 104, backgroundColor: '#0f172a' },
  analysisImageLabel: {
    color: '#dbe4f0',
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 9,
  },

  emptyHistoryBox: {
    backgroundColor: '#111b2e',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#22304a',
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  emptyHistoryImage: { width: 38, height: 38, opacity: 0.78 },
  emptyText: { flex: 1, color: '#94a3b8', fontSize: 14, lineHeight: 22 },
  historyItem: {
    backgroundColor: '#111b2e',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#22304a',
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  historyTitle: { color: '#ffffff', fontSize: 14, fontWeight: '700', marginBottom: 4 },
  historyDetail: { color: '#94a3b8', fontSize: 12 },
  historyScore: { color: '#7dd3fc', fontSize: 16, fontWeight: '800' },

  previewCard: {
    backgroundColor: '#172033',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#263246',
    padding: 14,
    marginBottom: 14,
  },
  previewHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  previewTitle: { color: '#ffffff', fontSize: 16, fontWeight: '700' },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  badgeSuccess: { backgroundColor: 'rgba(34,197,94,0.18)', borderWidth: 1, borderColor: 'rgba(34,197,94,0.35)' },
  badgeWarning: { backgroundColor: 'rgba(245,158,11,0.18)', borderWidth: 1, borderColor: 'rgba(245,158,11,0.35)' },
  badgeText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  previewWrap: {
    overflow: 'hidden',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#334155',
    height: 430,
    backgroundColor: '#020617',
  },
  webview: { flex: 1, backgroundColor: '#020617' },

  statusText: { color: '#dbe4f0', fontSize: 14, lineHeight: 22, marginBottom: 12 },
  statusGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  statusItem: {
    width: '47%',
    backgroundColor: '#111b2e',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#22304a',
  },
  statusLabel: { color: '#94a3b8', fontSize: 12, marginBottom: 6 },
  statusValue: { color: '#ffffff', fontSize: 15, fontWeight: '700' },
  successText: { color: '#22c55e' },
  warningText: { color: '#f59e0b' },

  controlCard: {
    backgroundColor: '#172033',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#263246',
    padding: 16,
    marginBottom: 14,
  },
  buttonRow: { flexDirection: 'row', gap: 12 },
  actionButton: { flex: 1, minHeight: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  greenButton: { backgroundColor: '#16a34a' },
  redButton: { backgroundColor: '#dc2626' },
  disabledButton: { backgroundColor: '#334155', opacity: 0.45 },
  actionText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },

  reportCard: {
    backgroundColor: '#172033',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#263246',
    padding: 16,
    marginBottom: 8,
  },
  reportHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  reportTitle: { color: '#ffffff', fontSize: 18, fontWeight: '800' },
  scoreBadge: { backgroundColor: '#1d4ed8', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  scoreBadgeText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
  reportHeadline: { color: '#86efac', fontSize: 14, lineHeight: 21, marginBottom: 12, fontWeight: '700' },
  resultGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 12 },
  resultItem: {
    width: '47%',
    backgroundColor: '#111b2e',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#22304a',
  },
  resultLabel: { color: '#94a3b8', fontSize: 12, marginBottom: 6 },
  resultValue: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  resultSectionTitle: { color: '#ffffff', fontSize: 15, fontWeight: '700', marginTop: 10, marginBottom: 6 },
  resultBullet: { color: '#dbe4f0', fontSize: 14, lineHeight: 22, marginBottom: 4 },
});
