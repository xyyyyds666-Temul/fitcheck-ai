import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type FitBodyProfileInput,
  evaluateGarmentFit,
} from '../src/lib/fit-engine.ts';
import type { GarmentSizeRow, ParsedGarmentSpecs } from '../src/lib/providers/vlm-analyzer.ts';

interface EvalCaseRow {
  id: string;
  split: 'dev' | 'holdout';
  body: FitBodyProfileInput | null;
  specs: Partial<ParsedGarmentSpecs>;
  overrideChart?: Array<Partial<GarmentSizeRow> & { size: string }>;
  noChart?: boolean;
  expectedSize: string | null;
  expectedRoastKeywords: string[];
}

interface EvalConfig {
  engineVersion: string;
  thresholds: {
    sizeAccuracy: number;
    roastHitRate: number;
  };
}

function parseSplitArg(): 'dev' | 'holdout' | 'all' {
  const idx = process.argv.indexOf('--split');
  const val = idx >= 0 ? process.argv[idx + 1] : 'dev';
  if (val === 'holdout' || val === 'all') return val;
  return 'dev';
}

function toFullSizeRow(partial: Partial<GarmentSizeRow> & { size: string }): GarmentSizeRow {
  return {
    size: partial.size,
    garmentLengthCm: partial.garmentLengthCm ?? null,
    pantsLengthCm: partial.pantsLengthCm ?? null,
    chestCm: partial.chestCm ?? null,
    waistCm: partial.waistCm ?? null,
    hipCm: partial.hipCm ?? null,
    shoulderCm: partial.shoulderCm ?? null,
    sleeveCm: partial.sleeveCm ?? null,
    recommendedWeightKgRange: partial.recommendedWeightKgRange ?? null,
  };
}

function toFullSpecs(row: EvalCaseRow): ParsedGarmentSpecs {
  const rawChart = row.noChart
    ? []
    : (row.overrideChart ?? row.specs.sizeChart ?? []).map(toFullSizeRow);
  return {
    schemaVersion: 1,
    garmentName: row.specs.garmentName ?? '评测单品',
    category: row.specs.category ?? 'top',
    subCategory: row.specs.subCategory ?? '基础款',
    primaryColor: row.specs.primaryColor ?? '白色',
    secondaryColors: row.specs.secondaryColors ?? [],
    silhouette: row.specs.silhouette ?? 'regular',
    lengthClass: row.specs.lengthClass ?? 'regular',
    neckline: row.specs.neckline ?? null,
    sleeveStyle: row.specs.sleeveStyle ?? null,
    waistline: row.specs.waistline ?? null,
    fabricComposition: row.specs.fabricComposition ?? [{ material: '棉', percentage: 100 }],
    fabricFeelSummary: row.specs.fabricFeelSummary ?? '',
    craftHighlights: row.specs.craftHighlights ?? [],
    riskHintsFromVisual: row.specs.riskHintsFromVisual ?? [],
    hasSizeChartImage: !row.noChart && rawChart.length > 0,
    sizeChartSource: !row.noChart && rawChart.length > 0 ? 'ocr_from_chart' : 'inferred_no_chart',
    sizeChartUnit: 'cm',
    sizeChart: rawChart,
    analyzerMeta: {
      provider: 'zhipu',
      model: 'eval-deterministic',
      parserVersion: 2,
      analyzedAt: '2026-12-26T00:00:00.000Z',
    },
  };
}

function getCommitSha(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim().length > 0;
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return 'unknown';
  }
}

function main() {
  const split = parseSplitArg();
  const root = process.cwd();
  const config = JSON.parse(readFileSync(join(root, 'evals/config.json'), 'utf8')) as EvalConfig;
  const rawLines = readFileSync(join(root, 'evals/golden_set.jsonl'), 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  const allCases = rawLines.map(line => JSON.parse(line) as EvalCaseRow);
  const targetCases = split === 'all' ? allCases : allCases.filter(c => c.split === split);

  let sizePass = 0;
  let roastTotalKeywords = 0;
  let roastHitKeywords = 0;
  const failures: Array<{ id: string; kind: string; detail: string }> = [];

  for (const item of targetCases) {
    const { fitReport } = evaluateGarmentFit(toFullSpecs(item), item.body, []);

    if (fitReport.recommendedSize === item.expectedSize) {
      sizePass += 1;
    } else {
      failures.push({
        id: item.id,
        kind: 'size',
        detail: `expected=${String(item.expectedSize)} actual=${String(fitReport.recommendedSize)}`,
      });
    }

    const joinedRoast = [
      fitReport.summaryHeadline,
      fitReport.proportionNote ?? '',
      ...fitReport.roastWarnings,
      ...fitReport.styleMemoryHits,
    ].join(' | ');

    for (const kw of item.expectedRoastKeywords) {
      roastTotalKeywords += 1;
      if (joinedRoast.includes(kw)) {
        roastHitKeywords += 1;
      } else {
        failures.push({
          id: item.id,
          kind: 'roast_keyword',
          detail: `missing keyword="${kw}" in [${joinedRoast}]`,
        });
      }
    }
  }

  const sizeAccuracy = targetCases.length > 0 ? sizePass / targetCases.length : 1;
  const roastHitRate = roastTotalKeywords > 0 ? roastHitKeywords / roastTotalKeywords : 1;
  const commit = getCommitSha();
  const dateStamp = new Date().toISOString().slice(0, 10);

  const summary = {
    date: new Date().toISOString(),
    commit,
    engineVersion: config.engineVersion,
    split,
    caseCount: targetCases.length,
    sizeAccuracy: Number(sizeAccuracy.toFixed(4)),
    roastHitRate: Number(roastHitRate.toFixed(4)),
    thresholds: config.thresholds,
    failures,
  };

  mkdirSync(join(root, 'evals/results'), { recursive: true });
  const outPath = join(root, 'evals/results', `${dateStamp}-${commit}-${split}.json`);
  writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  console.log(
    `[eval] split=${split} cases=${targetCases.length} sizeAccuracy=${(sizeAccuracy * 100).toFixed(1)}% (min ${(config.thresholds.sizeAccuracy * 100).toFixed(0)}%) roastHitRate=${(roastHitRate * 100).toFixed(1)}% (min ${(config.thresholds.roastHitRate * 100).toFixed(0)}%)`,
  );
  if (failures.length > 0) {
    console.log('[eval] failures:', failures);
  }
  console.log(`[eval] saved result -> ${outPath}`);

  if (sizeAccuracy < config.thresholds.sizeAccuracy || roastHitRate < config.thresholds.roastHitRate) {
    process.exit(1);
  }
}

main();
