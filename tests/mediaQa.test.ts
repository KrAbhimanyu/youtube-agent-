import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { promisify } from 'node:util';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt_agent_media_test_'));
process.env.YT_AGENT_DB_PATH = path.join(tmpDir, 'test.db');

const { db, getProjectDir, resolveSafeProjectFile } = await import('../server/db.ts');
const {
  computeFileSha256,
  probeMedia,
  resolveSceneAssetFile,
  synthesizeProjectVideo,
  validateUploadedImageAsset,
  validateVideoQuality,
  validateWavAudio,
} = await import('../server/media.ts');
const { buildSceneSvg, buildThumbnailSvg, renderSvgFileToPng } = await import('../server/svgRenderer.ts');

import type { ScriptScene } from '../server/gemini.ts';

const execFileAsync = promisify(execFile);

after(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('renders 1280x720 thumbnail PNG and verifies image upload validation + JPEG-to-PNG normalization', async () => {
  const projectId = `proj_thumb_test_${Date.now()}`;
  const dir = getProjectDir(projectId);
  try {
    const thumbFile = resolveSafeProjectFile(projectId, 'thumb_0.png');
    const svg = buildThumbnailSvg({
      id: 'thumb_1',
      headline: 'TEST HEADLINE',
      sublabel: 'Verified Resolution',
      badgeText: 'QA TEST',
      primaryColor: '#EF4444',
      backgroundColor: '#090D16',
      compositionStyle: 'bold_split',
    });
    renderSvgFileToPng(svg, thumbFile, 1280);
    const probe = await probeMedia(thumbFile);
    assert.equal(probe.width, 1280);
    assert.equal(probe.height, 720);

    const validBuf = fs.readFileSync(thumbFile);
    const validated = await validateUploadedImageAsset(validBuf, 'thumbnail', 'image/png');
    assert.equal(validated.width, 1280);
    assert.equal(validated.height, 720);

    // Tiny thumbnail (320x180) must be rejected
    const tinyFile = resolveSafeProjectFile(projectId, 'tiny.png');
    renderSvgFileToPng(svg, tinyFile, 320);
    const tinyBuf = fs.readFileSync(tinyFile);
    await assert.rejects(
      () => validateUploadedImageAsset(tinyBuf, 'thumbnail', 'image/png'),
      /at least 1280x720/
    );

    // Real square JPEG (800x800) uploaded as scene image must preserve aspect ratio & normalize to valid PNG
    const squareJpg = resolveSafeProjectFile(projectId, 'square_scene.jpg');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1e293b:s=800x800:d=1',
      '-frames:v',
      '1',
      '-c:v',
      'mjpeg',
      squareJpg,
    ]);
    const jpgBuf = fs.readFileSync(squareJpg);
    assert.equal(jpgBuf[0], 0xff);
    assert.equal(jpgBuf[1], 0xd8);

    const normScene = await validateUploadedImageAsset(jpgBuf, 'scene', 'image/jpeg');
    assert.equal(normScene.ext, 'png');
    assert.equal(normScene.width, 800);
    assert.equal(normScene.height, 800);
    // Normalized buffer MUST have genuine PNG magic signature
    assert.equal(normScene.normalizedBuffer[0], 0x89);
    assert.equal(normScene.normalizedBuffer[1], 0x50);
    assert.equal(normScene.normalizedBuffer[2], 0x4e);
    assert.equal(normScene.normalizedBuffer[3], 0x47);

    // Spoofed MIME (JPEG bytes claiming image/png) must be rejected
    await assert.rejects(
      () => validateUploadedImageAsset(jpgBuf, 'scene', 'image/png'),
      /does not match a valid PNG image/
    );

    // Corrupted / fake bytes claiming PNG must be rejected
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
    await assert.rejects(() => validateUploadedImageAsset(fakePng, 'scene', 'image/png'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('synthesizes 1920x1080 MP4 with stable sceneIds, verifies streaming SHA-256, and enforces silent audio QA failure', async () => {
  const projectId = `proj_media_qa_${Date.now()}`;
  const dir = getProjectDir(projectId);

  try {
    const scenes: ScriptScene[] = [
      {
        sceneId: 'sc_alpha111111',
        sceneIndex: 0,
        sectionLabel: 'Hook',
        narration: 'Scene alpha stays matched to its exact voiceover even after reordering.',
        onScreenText: 'Alpha Check',
        visualConcept: 'Clean vector diagram',
        graphicType: 'hero_stat',
        statHighlight: '1080p',
        bulletPoints: ['Synced captions', 'Stable ID'],
        cameraMotion: 'zoom_in',
        accentColor: '#EF4444',
      },
      {
        sceneId: 'sc_beta2222222',
        sceneIndex: 1,
        sectionLabel: 'Middle To Delete',
        narration: 'Middle scene that will be deleted before render.',
        onScreenText: 'Temporary Scene',
        visualConcept: 'Temporary visual',
        graphicType: 'timeline',
        statHighlight: 'Temp',
        bulletPoints: ['Delete test'],
        cameraMotion: 'pan_left',
        accentColor: '#F59E0B',
      },
      {
        sceneId: 'sc_gamma333333',
        sceneIndex: 2,
        sectionLabel: 'Conclusion',
        narration: 'Ensuring captions, loudness, and thumbnail dimensions pass before upload.',
        onScreenText: 'Ready For Review',
        visualConcept: 'Verification summary',
        graphicType: 'timeline',
        statHighlight: 'Verified',
        bulletPoints: ['H264 MP4', 'AAC 48kHz'],
        cameraMotion: 'zoom_out',
        accentColor: '#3B82F6',
      },
    ];

    for (let i = 0; i < scenes.length; i++) {
      const { filePath: wavFile } = resolveSceneAssetFile(projectId, scenes[i], 'wav');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=${300 + i * 110}:duration=2.6`,
        '-ar',
        '24000',
        '-ac',
        '1',
        wavFile,
      ]);
      const audioCheck = await validateWavAudio(wavFile);
      assert.equal(audioCheck.valid, true);

      const { filePath: pngFile } = resolveSceneAssetFile(projectId, scenes[i], 'png');
      renderSvgFileToPng(buildSceneSvg(scenes[i], 'Media QA Test', scenes.length), pngFile, 1920);
    }

    // Reorder (gamma first, alpha second) and delete beta -> assets MUST stay paired to sceneId
    const reorderedScenes: ScriptScene[] = [
      { ...scenes[2], sceneIndex: 0 },
      { ...scenes[0], sceneIndex: 1 },
    ];

    const thumbFile = resolveSafeProjectFile(projectId, 'thumb_0.png');
    renderSvgFileToPng(
      buildThumbnailSvg({
        id: 'thumb_1',
        headline: 'QA PASS',
        sublabel: 'Full Pipeline',
        badgeText: '1080P',
        primaryColor: '#10B981',
        backgroundColor: '#090D16',
        compositionStyle: 'stat_spotlight',
      }),
      thumbFile,
      1280
    );

    const build = await synthesizeProjectVideo({
      projectId,
      videoTitle: 'Media QA Test',
      scenes: reorderedScenes,
      burnCaptions: true,
      ambientBed: false,
    });
    assert.ok(build.durationSec >= 5);
    assert.equal(build.scenes[0].sceneId, 'sc_gamma333333');
    assert.equal(build.scenes[1].sceneId, 'sc_alpha111111');
    assert.match(build.scenes[0].audioPath || '', /scene_sc_gamma333333\.wav/);
    assert.match(build.scenes[1].imagePath || '', /scene_sc_alpha111111\.png/);

    // Verify streaming SHA-256 matches exact file digest
    const masterFile = resolveSafeProjectFile(projectId, 'master.mp4');
    const streamedHash = await computeFileSha256(masterFile);
    const referenceHash = crypto.createHash('sha256').update(fs.readFileSync(masterFile)).digest('hex');
    assert.equal(streamedHash, referenceHash);
    assert.equal(build.videoHash, referenceHash);

    const qaPass = await validateVideoQuality({
      projectId,
      seo: {
        title: 'Automated Media Pipeline QA Verification Test Video',
        description:
          'Complete description covering chapter timestamps and automated YouTube verification.\n\n00:00 Conclusion\n00:03 Hook',
        tags: ['qa', 'ffmpeg', 'youtube'],
      },
      thumbnailFilename: 'thumb_0.png',
      scenes: build.scenes,
    });
    assert.equal(qaPass.passed, true);
    assert.equal(qaPass.probe?.width, 1920);
    assert.equal(qaPass.probe?.height, 1080);

    // Silent WAV + silent master MUST fail QA
    const silentWav = resolveSafeProjectFile(projectId, 'silent.wav');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=24000:cl=mono',
      '-t',
      '2.0',
      silentWav,
    ]);
    const silentCheck = await validateWavAudio(silentWav);
    assert.equal(silentCheck.valid, false);
    assert.match(silentCheck.reason || '', /silent/i);

    const silentMaster = resolveSafeProjectFile(projectId, 'master_silent.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      masterFile,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo',
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-shortest',
      silentMaster,
    ]);
    fs.renameSync(silentMaster, masterFile);

    const qaFail = await validateVideoQuality({
      projectId,
      seo: {
        title: 'Automated Media Pipeline QA Verification Test Video',
        description: 'Complete description covering chapter timestamps and automated checks.',
        tags: ['qa'],
      },
      thumbnailFilename: 'thumb_0.png',
      scenes: build.scenes,
    });
    assert.equal(qaFail.passed, false);
    const loudnessCheck = qaFail.checks.find((c) => c.id === 'loudness');
    assert.equal(loudnessCheck?.status, 'fail');
  } finally {
    db.prepare('DELETE FROM job_logs WHERE project_id = ?').run(projectId);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
