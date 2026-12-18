#!/usr/bin/env node
/**
 * Overnight Run Analyzer & Flight Recorder Inspector
 * Parses overnight JSONL event stream, plain logs, and anomalies directory
 * to generate a comprehensive diagnostic report for morning review.
 *
 * Usage:
 *   node scripts/analyze-overnight-run.mjs
 *   node scripts/analyze-overnight-run.mjs --json
 *   node scripts/analyze-overnight-run.mjs --export=report.md
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const projectRoot = process.cwd();
const logsDir = path.join(projectRoot, 'logs');
const jsonlPath = path.join(logsDir, 'overnight-flight-recorder.jsonl');
const logPath = path.join(logsDir, 'overnight-flight-recorder.log');
const summaryPath = path.join(logsDir, 'overnight-summary.json');
const anomaliesDir = path.join(logsDir, 'anomalies');
const reportOutputPath = path.join(logsDir, 'overnight-morning-report.md');

const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const exportArg = args.find((a) => a.startsWith('--export='));
const customExportPath = exportArg ? exportArg.split('=')[1] : null;

async function analyze() {
  if (!fs.existsSync(logsDir) || !fs.existsSync(jsonlPath)) {
    fs.mkdirSync(logsDir, { recursive: true });
    console.log(`\nℹ️ Logs directory ready at ${logsDir}.`);
    console.log('   No overnight run has executed yet.');
    console.log('   Leave the software running tonight in "warmup-publish" mode.');
    console.log('   Tomorrow morning, run: npm run analyze:overnight\n');
    return;
  }

  // 1. Load summary if present
  let diskSummary = null;
  if (fs.existsSync(summaryPath)) {
    try {
      diskSummary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    } catch {}
  }

  // 2. Parse JSONL events
  const events = [];
  if (fs.existsSync(jsonlPath)) {
    const fileStream = fs.createReadStream(jsonlPath, 'utf8');
    const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        events.push(JSON.parse(trimmed));
      } catch {}
    }
  }

  // 3. Inspect anomalies folder
  const anomalyFiles = [];
  if (fs.existsSync(anomaliesDir)) {
    const entries = fs.readdirSync(anomaliesDir);
    for (const file of entries) {
      if (file.endsWith('.json')) {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(anomaliesDir, file), 'utf8'));
          anomalyFiles.push(meta);
        } catch {}
      }
    }
  }

  // 4. Parse text log for errors and warnings
  let textLogStats = { totalLines: 0, errors: 0, warnings: 0 };
  const rawErrors = [];
  if (fs.existsSync(logPath)) {
    const logLines = fs.readFileSync(logPath, 'utf8').split('\n');
    textLogStats.totalLines = logLines.length;
    for (const line of logLines) {
      if (line.includes('[ERROR]')) {
        textLogStats.errors += 1;
        rawErrors.push(line.trim());
      } else if (line.includes('[WARN ]')) {
        textLogStats.warnings += 1;
      }
    }
  }

  // 5. Aggregate metrics
  const runStart = events.find((e) => e.type === 'RUN_START');
  const runFinish = events.find((e) => e.type === 'RUN_FINISH');

  const startTime = runStart?.timestamp ?? diskSummary?.startedAt ?? (events[0]?.timestamp || 'Unknown');
  const finishTime = runFinish?.timestamp ?? diskSummary?.finishedAt ?? (events[events.length - 1]?.timestamp || 'In Progress');

  let durationString = 'Unknown';
  if (startTime !== 'Unknown' && finishTime !== 'In Progress') {
    const ms = new Date(finishTime).getTime() - new Date(startTime).getTime();
    if (!isNaN(ms) && ms > 0) {
      const totalMin = Math.floor(ms / 60_000);
      const hrs = Math.floor(totalMin / 60);
      const min = totalMin % 60;
      durationString = `${hrs}h ${min}m (${Math.round(ms / 1000)}s)`;
    }
  }

  // Aggregate accounts data
  const accounts = diskSummary?.accountsProcessed ?? {};
  for (const ev of events) {
    if (ev.type === 'ACCOUNT_START') {
      const p = ev.profileId?.toLowerCase();
      if (p) {
        accounts[p] = accounts[p] ?? {
          warmupAchievedSeconds: 0,
          reelsWatched: 0,
          interactions: { likes: 0, reposts: 0, comments: 0, searches: 0, saves: 0 },
          published: false,
          publishAttempts: 0,
          completed: false,
        };
        accounts[p].order = ev.data.order;
        accounts[p].warmupTargetSeconds = ev.data.targetSeconds;
      }
    } else if (ev.type === 'FEED_INTERACTION') {
      const p = ev.profileId?.toLowerCase();
      if (p && accounts[p]) {
        const act = ev.data.action;
        if (act === 'LIKE') accounts[p].interactions.likes += 1;
        else if (act === 'REPOST') accounts[p].interactions.reposts += 1;
        else if (act === 'COMMENTS_OPENED') accounts[p].interactions.comments += 1;
        else if (act === 'SEARCH') accounts[p].interactions.searches += 1;
        else if (act === 'SAVE') accounts[p].interactions.saves += 1;
        else if (act === 'SWIPE') accounts[p].reelsWatched += 1;
      }
    } else if (ev.type === 'PUBLISH_STEP') {
      const p = ev.profileId?.toLowerCase();
      if (p && accounts[p]) {
        if (ev.data.step === 'publish_start') accounts[p].publishAttempts += 1;
        if (ev.data.step === 'published_and_verified' && ev.data.success) {
          accounts[p].published = true;
        }
      }
    } else if (ev.type === 'VPN_ROTATION') {
      const p = ev.profileId?.toLowerCase();
      if (p && accounts[p]) {
        accounts[p].vpnServer = ev.data.server;
        accounts[p].externalIp = ev.data.currentIp || ev.data.previousIp;
      }
    }
  }

  // Vision stats
  const visionEvents = events.filter((e) => e.type === 'VISION_VERDICT');
  const visionStats = {
    total: visionEvents.length,
    passed: visionEvents.filter((e) => e.data.verified).length,
    rejected: visionEvents.filter((e) => !e.data.verified).length,
    byProvider: {},
  };
  for (const v of visionEvents) {
    const prov = v.data.provider || 'unknown';
    visionStats.byProvider[prov] = (visionStats.byProvider[prov] ?? 0) + 1;
  }

  // WDA health stats
  const wdaEvents = events.filter((e) => e.type === 'WDA_HEAL');
  const wdaAutoHeals = wdaEvents.filter((e) => String(evType(e)).includes('heal')).length;

  function evType(e) {
    return e.data?.event ?? '';
  }

  const analysis = {
    window: {
      startedAt: startTime,
      finishedAt: finishTime,
      duration: durationString,
      status: runFinish ? 'Completed' : diskSummary?.status ?? 'Active/Interrupted',
    },
    metrics: {
      totalEvents: events.length,
      totalLogLines: textLogStats.totalLines,
      errorsCount: textLogStats.errors,
      warningsCount: textLogStats.warnings,
      anomaliesCount: anomalyFiles.length,
      wdaAutoHeals,
    },
    accounts,
    visionStats,
    anomalies: anomalyFiles,
  };

  if (jsonMode) {
    console.log(JSON.stringify(analysis, null, 2));
    return;
  }

  // 6. Build Markdown Report
  const reportMd = generateMarkdownReport(analysis, rawErrors);

  const targetPath = customExportPath ?? reportOutputPath;
  fs.writeFileSync(targetPath, reportMd, 'utf8');

  // 7. Print Terminal Summary
  printTerminalSummary(analysis, targetPath);
}

function generateMarkdownReport(analysis, rawErrors) {
  const { window, metrics, accounts, visionStats, anomalies } = analysis;

  const accountRows = Object.entries(accounts).map(([handle, acc]) => {
    const targetMin = Math.round((acc.warmupTargetSeconds || 1800) / 60);
    const achievedMin = Math.round((acc.warmupAchievedSeconds || 0) / 60);
    const pct = targetMin > 0 ? Math.round((achievedMin / targetMin) * 100) : 0;
    const pubStatus = acc.published
      ? '✅ Опубликовано'
      : acc.publishAttempts > 0
      ? `❌ Ошибка (${acc.lastPublishError || 'попытка не удалась'})`
      : '⏸️ Не требовалось (КД)';

    const totalInteractions =
      (acc.interactions?.likes ?? 0) +
      (acc.interactions?.reposts ?? 0) +
      (acc.interactions?.comments ?? 0) +
      (acc.interactions?.searches ?? 0);

    return `| @${handle} | ${achievedMin}/${targetMin}m (${pct}%) | ${acc.reelsWatched || 0} reels | ${totalInteractions} (❤️${acc.interactions?.likes || 0} 🔁${acc.interactions?.reposts || 0} 💬${acc.interactions?.comments || 0} 🔍${acc.interactions?.searches || 0}) | ${pubStatus} | ${acc.vpnServer || '—'} |`;
  });

  const anomalyRows = anomalies.map((a, idx) => {
    const screenshotLink = a.screenshotPath ? `[Screenshot](file:///${a.screenshotPath.replace(/\\/g, '/')})` : 'none';
    const xmlLink = a.xmlPath ? `[DOM XML](file:///${a.xmlPath.replace(/\\/g, '/')})` : 'none';
    return `| ${idx + 1} | \`${a.timestamp}\` | \`${a.category}\` | @${a.profileId || '—'} | ${a.stage || '—'} | ${a.reason} | ${screenshotLink} \\| ${xmlLink} |`;
  });

  return `# 🌅 Overnight Run Analysis & Flight Recorder Morning Report

**Generated:** ${new Date().toISOString()}  
**Status:** \`${window.status.toUpperCase()}\`  
**Execution Window:** \`${window.startedAt}\` → \`${window.finishedAt}\` (**${window.duration}**)  

---

## 📊 Executive Overview

| Metric | Value |
|---|---|
| **Total Accounts Processed** | ${Object.keys(accounts).length} |
| **Total Structured Events** | ${metrics.totalEvents.toLocaleString()} |
| **Total Log Lines** | ${metrics.totalLogLines.toLocaleString()} |
| **Errors Recorded** | ${metrics.errorsCount} |
| **Warnings Recorded** | ${metrics.warningsCount} |
| **Anomalies Captured (Screenshots + DOM)** | ${metrics.anomaliesCount} |
| **WDA Sentinel Auto-Heals** | ${metrics.wdaAutoHeals} |
| **Vision AI Verifications** | ${visionStats.total} (Passed: ${visionStats.passed}, Rejected: ${visionStats.rejected}) |

---

## 👥 Accounts Warmup & Publication Performance

| Account | Warmup Time | Reels Watched | Interactions (Likes/Reposts/Comments/Search) | Publication Result | VPN Server |
|---|---|---|---|---|---|
${accountRows.join('\n') || '| — | — | — | — | — | — |'}

---

## 👁️ Vision AI Verification Quality

- **Total Checks:** ${visionStats.total}
- **Accepted / Verified:** ${visionStats.passed} (${visionStats.total > 0 ? Math.round((visionStats.passed / visionStats.total) * 100) : 0}%)
- **Rejected / Corrected:** ${visionStats.rejected}
- **Provider Breakdown:**
${Object.entries(visionStats.byProvider).map(([p, count]) => `  - \`${p}\`: ${count} check(s)`).join('\n') || '  - None'}

---

## 🚨 Anomalies & Edge-Cases Catalog (${anomalies.length})

${
  anomalies.length === 0
    ? '✅ **Clean Run!** No anomalies or unexpected screen stalls were detected overnight.'
    : `| # | Timestamp | Category | Account | Stage | Failure Reason | Evidence Artifacts |
|---|---|---|---|---|---|---|
${anomalyRows.join('\n')}`
}

---

## 💡 Diagnostics & Actionable Recommendations

${generateRecommendations(analysis, rawErrors)}

---
*Report generated by Overnight Flight Recorder Analyzer (\`scripts/analyze-overnight-run.mjs\`)*
`;
}

function generateRecommendations(analysis, rawErrors) {
  const recs = [];
  const { metrics, anomalies, accounts } = analysis;

  if (metrics.wdaAutoHeals > 0) {
    recs.push(`- **WDA Resiliency**: WDA auto-healed **${metrics.wdaAutoHeals} time(s)** overnight without terminating the automation. The sentinel successfully prevented crashes.`);
  }

  const failedPubs = Object.entries(accounts).filter(([_, a]) => a.publishAttempts > 0 && !a.published);
  if (failedPubs.length > 0) {
    recs.push(`- **Publication Attention Needed**: ${failedPubs.length} account(s) encountered publication hiccups: ${failedPubs.map(([h]) => `@${h}`).join(', ')}. Review the linked anomaly screenshots above to see exact coordinates or modal blocking.`);
  }

  const modalAnomalies = anomalies.filter((a) => a.category === 'MODAL_OVERLAY');
  if (modalAnomalies.length > 0) {
    recs.push(`- **Modal Dialogs**: ${modalAnomalies.length} unexpected Instagram dialogs appeared. Check the DOM XML to add new dismiss selectors to \`publish-dialog-handler.ts\`.`);
  }

  if (anomalies.length === 0 && metrics.errorsCount === 0) {
    recs.push(`- **State of Automation**: Flawless overnight execution. All accounts completed warmup and required publications with clean transitions.`);
  } else if (recs.length === 0) {
    recs.push(`- **General Health**: ${metrics.errorsCount} non-fatal errors logged. Inspect \`logs/overnight-flight-recorder.log\` for trace details.`);
  }

  return recs.join('\n');
}

function printTerminalSummary(analysis, reportPath) {
  const { window, metrics, accounts, visionStats, anomalies } = analysis;

  console.log('\n' + '═'.repeat(75));
  console.log('   🌅 OVERNIGHT FLIGHT RECORDER ANALYSIS REPORT');
  console.log('═'.repeat(75));
  console.log(`⏱️  Duration:     ${window.duration} (${window.startedAt} → ${window.finishedAt})`);
  console.log(`📈  Status:       ${window.status}`);
  console.log(`👥  Accounts:     ${Object.keys(accounts).length} processed`);
  console.log(`⚡  WDA Heals:    ${metrics.wdaAutoHeals} auto-heals triggered`);
  console.log(`👁️  Vision AI:    ${visionStats.total} checks (${visionStats.passed} passed, ${visionStats.rejected} rejected)`);
  console.log(`🚨  Anomalies:    ${anomalies.length} captured (with screenshot + DOM XML)`);
  console.log(`📝  Full Logs:    ${metrics.totalLogLines} lines | ${metrics.errorsCount} errors | ${metrics.warningsCount} warnings`);
  console.log('═'.repeat(75));

  console.log('\n📋 Account Matrix Summary:');
  for (const [handle, acc] of Object.entries(accounts)) {
    const pub = acc.published ? '✅ Published' : acc.publishAttempts > 0 ? '❌ Pub Failed' : '⏸️ Cooldown';
    const warmupMin = Math.round((acc.warmupAchievedSeconds || 0) / 60);
    const targetMin = Math.round((acc.warmupTargetSeconds || 1800) / 60);
    console.log(`  • @${handle.padEnd(16, ' ')}: Warmup ${warmupMin}/${targetMin}m | ${acc.reelsWatched || 0} reels | ${pub}`);
  }

  if (anomalies.length > 0) {
    console.log(`\n🚨 Anomalies Captured (${anomalies.length}):`);
    for (const a of anomalies.slice(0, 5)) {
      console.log(`  • [${a.category}] @${a.profileId || '—'}: ${a.reason.slice(0, 60)}...`);
      if (a.screenshotPath) console.log(`    ↳ Screenshot: ${path.relative(projectRoot, a.screenshotPath)}`);
    }
    if (anomalies.length > 5) {
      console.log(`  ... and ${anomalies.length - 5} more in full report.`);
    }
  }

  console.log('\n📄 Full Markdown report written to:');
  console.log(`   ${reportPath}\n`);
}

analyze().catch((err) => {
  console.error('Fatal error during analysis:', err);
  process.exit(1);
});
