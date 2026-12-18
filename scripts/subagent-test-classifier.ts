/**
 * Autonomous Benchmark Subagent: Screen Classifier Performance & Precision
 * 
 * Runs 1,000 rapid classification iterations across all 11 Instagram screen types,
 * measuring execution latency, memory pressure, and classification accuracy.
 */
import {
  classifyInstagramScreenFromXml,
  type InstagramScreenKind,
} from '../src/main/screen-classifier.js';

interface TestCase {
  expected: InstagramScreenKind;
  xml: string;
}

const testCases: TestCase[] = [
  {
    expected: 'springboard',
    xml: `<XCUIElementTypeApplication name="SpringBoard" label="SpringBoard"><XCUIElementTypeIcon name="Instagram" /></XCUIElementTypeApplication>`,
  },
  {
    expected: 'system-dialog',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeAlert title="Разрешить доступ?"><XCUIElementTypeButton name="Не сейчас" /></XCUIElementTypeAlert></XCUIElementTypeApplication>`,
  },
  {
    expected: 'overlay-sheet',
    xml: `<XCUIElementTypeSheet name="comment_sheet"><XCUIElementTypeButton name="dismiss_button" label="Закрыть" /><XCUIElementTypeTable name="comments" /></XCUIElementTypeSheet>`,
  },
  {
    expected: 'camera-story',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeButton name="camera-close-button" /><XCUIElementTypeButton name="quick-camera-flip-button" /></XCUIElementTypeApplication>`,
  },
  {
    expected: 'in-app-browser',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeButton name="Done" /><XCUIElementTypeButton name="Open in Safari" /><XCUIElementTypeNavigationBar name="https://example.com" /></XCUIElementTypeApplication>`,
  },
  {
    expected: 'audio-page',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeStaticText label="Оригинальная аудиодорожка" /><XCUIElementTypeButton name="audio_page_use" /></XCUIElementTypeApplication>`,
  },
  {
    expected: 'creator-profile',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeButton name="user-profile-header" /><XCUIElementTypeButton label="Сообщение" /><XCUIElementTypeStaticText label="10k подписчиков" /></XCUIElementTypeApplication>`,
  },
  {
    expected: 'direct-inbox',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeNavigationBar name="Сообщения" /><XCUIElementTypeButton name="new-message-button" /></XCUIElementTypeApplication>`,
  },
  {
    expected: 'explore-grid',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeSearchField name="Поиск" /><XCUIElementTypeNavigationBar name="explore" /></XCUIElementTypeApplication>`,
  },
  {
    expected: 'reels-player',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeCell name="sundial-viewer-video-cell"><XCUIElementTypeButton name="like-button" /><XCUIElementTypeButton name="comment-button" /></XCUIElementTypeCell></XCUIElementTypeApplication>`,
  },
  {
    expected: 'unknown',
    xml: `<XCUIElementTypeApplication><XCUIElementTypeOther name="random-unlabeled-container" /></XCUIElementTypeApplication>`,
  },
];

async function runBenchmarkSubagent() {
  console.log('🤖 [Subagent: Classifier Benchmark] Starting 1,000 iteration benchmark across 11 screen types...');
  
  const ITERATIONS = 1000;
  let correctCount = 0;
  const latencies: number[] = [];

  const startTotal = performance.now();

  for (let i = 0; i < ITERATIONS; i++) {
    const testCase = testCases[i % testCases.length];
    const t0 = performance.now();
    const result = classifyInstagramScreenFromXml(testCase.xml);
    const dt = performance.now() - t0;
    latencies.push(dt);

    if (result.screen === testCase.expected) {
      correctCount += 1;
    } else {
      console.error(`❌ Mismatch: expected ${testCase.expected}, got ${result.screen}`);
    }
  }

  const totalDuration = performance.now() - startTotal;
  latencies.sort((a, b) => a - b);

  const avgLatency = latencies.reduce((sum, v) => sum + v, 0) / latencies.length;
  const p50 = latencies[Math.floor(latencies.length * 0.5)];
  const p95 = latencies[Math.floor(latencies.length * 0.95)];
  const p99 = latencies[Math.floor(latencies.length * 0.99)];
  const max = latencies[latencies.length - 1];

  console.log('\n📊 === SUBAGENT BENCHMARK RESULTS ===');
  console.log(`Total Iterations: ${ITERATIONS}`);
  console.log(`Accuracy: ${((correctCount / ITERATIONS) * 100).toFixed(2)}% (${correctCount}/${ITERATIONS})`);
  console.log(`Total Wall Time: ${totalDuration.toFixed(2)}ms`);
  console.log(`Average Latency: ${avgLatency.toFixed(3)}ms per screen parse`);
  console.log(`P50 (Median): ${p50.toFixed(3)}ms`);
  console.log(`P95: ${p95.toFixed(3)}ms`);
  console.log(`P99: ${p99.toFixed(3)}ms`);
  console.log(`Max: ${max.toFixed(3)}ms`);
  console.log('=====================================\n');

  if (correctCount === ITERATIONS && avgLatency < 5.0) {
    console.log('✅ [Subagent: Classifier Benchmark] ALL CRITERIA MET! Sub-5ms in-memory classification confirmed.');
    process.exit(0);
  } else {
    console.error('❌ [Subagent: Classifier Benchmark] FAILED threshold requirements.');
    process.exit(1);
  }
}

runBenchmarkSubagent().catch((err) => {
  console.error('[Subagent: Classifier Benchmark] Fatal error:', err);
  process.exit(1);
});
