import React, { useState } from 'react';
import {
  Image,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Bot, Camera, ChevronLeft, ChevronRight } from 'lucide-react-native';

import OriginalAIAnalysis from './AIAnalysis';
import RealtimeFootworkMode from './RealtimeFootworkMode';

type ScreenMode = 'MENU' | 'ORIGINAL_AI' | 'REALTIME_FOOTWORK';

const recoLogo = require('../../assets/images/reco-logo.png');
const readyImage = require('../../assets/images/ready_perfect.png');
const smashImage = require('../../assets/images/smash_perfect.png');

export default function AIAnalysisHub() {
  const [screenMode, setScreenMode] = useState<ScreenMode>('MENU');

  if (screenMode === 'ORIGINAL_AI') {
    return (
      <View style={styles.originalWrap}>
        <OriginalAIAnalysis />
        <TouchableOpacity
          style={styles.originalBackButton}
          onPress={() => setScreenMode('MENU')}
          activeOpacity={0.85}
        >
          <ChevronLeft size={24} color="#FFFFFF" />
        </TouchableOpacity>
      </View>
    );
  }

  if (screenMode === 'REALTIME_FOOTWORK') {
    return <RealtimeFootworkMode onBack={() => setScreenMode('MENU')} />;
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#111827" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollContent}>
        <View style={styles.header}>
          <Image source={recoLogo} style={styles.logo} resizeMode="contain" />
          <View style={styles.headerTextWrap}>
            <Text style={styles.headerTitle}>AI 분석</Text>
            <Text style={styles.headerSubtitle}>기존 AI 영상 분석과 경기 실시간 분석을 선택하세요.</Text>
          </View>
        </View>

        <TouchableOpacity activeOpacity={0.86} style={styles.modeCard} onPress={() => setScreenMode('ORIGINAL_AI')}>
          <View style={styles.cardIconBox}><Bot size={26} color="#34D399" /></View>
          <View style={styles.cardTextWrap}>
            <Text style={styles.cardKicker}>ORIGINAL</Text>
            <Text style={styles.cardTitle}>기존 AI 영상 분석</Text>
            <Text style={styles.cardDescription}>스윙, 준비 자세, 풋워크 분석 등 기존 화면을 원본 그대로 실행합니다.</Text>
          </View>
          <View style={styles.thumbnailWrap}><Image source={smashImage} style={styles.thumbnail} resizeMode="contain" /></View>
          <ChevronRight size={22} color="#9CA3AF" />
        </TouchableOpacity>

        <TouchableOpacity activeOpacity={0.86} style={[styles.modeCard, styles.highlightCard]} onPress={() => setScreenMode('REALTIME_FOOTWORK')}>
          <View style={[styles.cardIconBox, styles.highlightIconBox]}><Camera size={26} color="#FFFFFF" /></View>
          <View style={styles.cardTextWrap}>
            <Text style={[styles.cardKicker, styles.newKicker]}>NEW</Text>
            <Text style={styles.cardTitle}>경기 실시간 분석</Text>
            <Text style={styles.cardDescription}>후방·전방카메라로 코트와 선수 움직임을 인식해 한 세트 단위로 평가합니다.</Text>
          </View>
          <View style={styles.thumbnailWrap}><Image source={readyImage} style={styles.thumbnail} resizeMode="contain" /></View>
          <ChevronRight size={22} color="#9CA3AF" />
        </TouchableOpacity>

        <View style={styles.noticeCard}>
          <Text style={styles.noticeTitle}>경기 실시간 분석 기준</Text>
          <Text style={styles.noticeText}>• 세로 촬영 기준</Text>
          <Text style={styles.noticeText}>• 전신이 보이는 단일 선수 기준</Text>
          <Text style={styles.noticeText}>• 전방/후방 카메라 전환 지원</Text>
          <Text style={styles.noticeText}>• 단식 코트 반면 기준선 오버레이</Text>
          <Text style={styles.noticeText}>• 세트 종료 후 종합 피드백 생성</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const CARD_BG = '#1F2937';
const PAGE_BG = '#111827';
const BORDER = '#374151';
const GREEN = '#34D399';

const styles = StyleSheet.create({
  originalWrap: { flex: 1, backgroundColor: PAGE_BG },
  originalBackButton: {
    position: 'absolute',
    top: 34,
    left: 14,
    zIndex: 99,
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: 'rgba(31,41,55,0.92)',
    borderWidth: 1,
    borderColor: BORDER,
    alignItems: 'center',
    justifyContent: 'center',
  },
  container: { flex: 1, backgroundColor: PAGE_BG },
  scrollContent: { padding: 20, paddingBottom: 34 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 22 },
  logo: { width: 54, height: 54, borderRadius: 16, backgroundColor: '#0B1220' },
  headerTextWrap: { flex: 1 },
  headerTitle: { color: '#FFFFFF', fontSize: 28, fontWeight: '800', letterSpacing: -0.5 },
  headerSubtitle: { color: '#9CA3AF', fontSize: 14, lineHeight: 20, marginTop: 4 },
  modeCard: {
    backgroundColor: CARD_BG,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 16,
    marginBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 3,
  },
  highlightCard: { borderColor: 'rgba(52,211,153,0.7)' },
  cardIconBox: { width: 48, height: 48, borderRadius: 16, backgroundColor: '#111827', alignItems: 'center', justifyContent: 'center' },
  highlightIconBox: { backgroundColor: GREEN },
  cardTextWrap: { flex: 1 },
  cardKicker: {
    alignSelf: 'flex-start',
    color: '#A7F3D0',
    backgroundColor: 'rgba(52,211,153,0.13)',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
    fontSize: 10,
    fontWeight: '800',
    marginBottom: 7,
  },
  newKicker: { color: '#111827', backgroundColor: GREEN },
  cardTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '800', marginBottom: 5 },
  cardDescription: { color: '#D1D5DB', fontSize: 13, lineHeight: 19 },
  thumbnailWrap: {
    width: 70,
    height: 70,
    borderRadius: 16,
    backgroundColor: '#111827',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbnail: { width: '100%', height: '100%' },
  noticeCard: { marginTop: 6, backgroundColor: CARD_BG, borderRadius: 20, borderWidth: 1, borderColor: BORDER, padding: 16 },
  noticeTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginBottom: 10 },
  noticeText: { color: '#D1D5DB', fontSize: 14, lineHeight: 23 },
});
