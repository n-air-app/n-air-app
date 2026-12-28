import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { AudioService } from 'services/audio';
import { LoudnessService } from 'services/loudness';
import { ScenesService } from 'services/scenes';

import { getApiClient } from '../helpers/api-client';
import { focusMain } from '../helpers/modules/core';
import { addScene } from '../helpers/modules/scenes';
import {
  addExistingSource,
  addSource,
  clickRemoveSource,
  selectSource,
} from '../helpers/modules/sources';
import { test, useWebdriver } from '../helpers/webdriver';

useWebdriver();

test('Mixer loudness classifies synthetic audio and highlights off-target gain', async (t) => {
  const browser = t.context.app.client;
  const api = await getApiClient();
  const audio = api.getResource<AudioService>('AudioService');
  const loudness = api.getResource<LoudnessService>('LoudnessService');
  for (const source of audio.getSourcesForCurrentScene()) source.setMuted(true);

  const file = path.join(t.context.cacheDir, 'loudness-tone.wav');
  const frames = 48000 * 16;
  const data = Buffer.alloc(44 + frames * 4);
  data.write('RIFF', 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(48000, 24);
  data.writeUInt32LE(192000, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(frames * 4, 40);
  for (let frame = 0; frame < frames; frame++) {
    const sample = Math.round(32767 * 0.177828 * Math.sin(2 * Math.PI * frame / 48));
    data.writeInt16LE(sample, 44 + frame * 4);
    data.writeInt16LE(sample, 46 + frame * 4);
  }
  writeFileSync(file, data);

  const scene = api.getResource<ScenesService>('ScenesService').activeScene;
  const source = scene.createAndAddSource('Loudness test tone', 'ffmpeg_source', {
    is_local_file: true, local_file: file, looping: true, close_when_inactive: false,
  })!;
  const mixerGain = '[data-test-source-name="Loudness test tone"] .gain';
  const panel = await browser.$('.mixer-loudness');
  const warningColor = await browser.execute(() => {
    const swatch = document.createElement('span');
    swatch.style.color = 'var(--color-yellow)';
    document.body.append(swatch);
    const color = getComputedStyle(swatch).color;
    swatch.remove();
    return color;
  });
  for (const [level, label, db, expected] of [
    ['ok', '適切', 0, -15], ['low', '小さい', -12, -27], ['high', '大きい', 6, -9],
  ] as const) {
    loudness.setGain(source.sourceId, db);
    await browser.waitUntil(async () => {
      const reading = Number(await panel.$('.number').getText());
      return Math.abs(reading - expected) < 0.3;
    }, { timeout: 12000, timeoutMsg: `Expected short-term loudness near ${expected} LUFS` });
    await browser.$(`.mixer-loudness.level-${level}`).waitForDisplayed({ timeout: 3000 });
    t.is(await panel.$('.message').getText(), label);
    if (level !== 'ok') {
      await browser.$(`${mixerGain}.attention`).waitForDisplayed({ timeout: 3000 });
      for (const element of [panel.$('.number'), browser.$(`${mixerGain} .gain-value`)]) {
        t.is(await browser.execute(node => getComputedStyle(node).color, await element), warningColor);
      }
    }
  }
  loudness.setShowPanel(false);
  await panel.waitForExist({ reverse: true });
  await browser.$(`${mixerGain}.attention`).waitForExist({ reverse: true });
  loudness.setShowPanel(true);
  await browser.$('.mixer-loudness.level-high').waitForDisplayed({ timeout: 12000 });
});

test('Adding and removing a AudioSource', async (t) => {
  const client = t.context.app.client;

  await addSource('ffmpeg_source', 'Source With Audio');
  await addSource('color_source', 'Source Without Audio');
  await focusMain();

  t.true(await client.$('.mixer-panel').$('div=Source With Audio').isExisting());
  t.false(await client.$('.mixer-panel').$('div=Source Without Audio').isExisting());

  await selectSource('Source With Audio');
  await clickRemoveSource('Source With Audio');

  await client
    .$('.mixer-panel')
    .$('div=Source With Audio')
    .waitForExist({ timeout: 5000, reverse: true });
});

test('Nested scenes should provide audio sources to mixer', async (t) => {
  const client = t.context.app.client;

  await addScene('1st Scene');
  await addSource('ffmpeg_source', 'Nested Media Source');
  await focusMain();

  await addScene('2nd Scene');
  await addSource('ffmpeg_source', 'Simple Media Source');
  await addExistingSource('scene', '1st Scene');

  await focusMain();
  t.true(await client.$('.mixer-panel').$('div=Simple Media Source').isExisting());
  t.true(await client.$('.mixer-panel').$('div=Nested Media Source').isExisting());
});

test('Mixer volume slider and mute functionality', async (t) => {
  const client = t.context.app.client;

  await addSource('ffmpeg_source', 'Audio Test Source');
  await focusMain();

  const mixerItem = await client.$('[data-test-source-name="Audio Test Source"]');

  // Test slider interaction
  const slider = await mixerItem.$('input[type="range"]');
  t.true(await slider.isExisting());

  // Get initial slider value
  const initialValue = await slider.getValue();
  t.is(initialValue, '1', 'Initial volume should be 1 (100%)');

  // Set slider value to 50%
  await slider.setValue('0.5');

  // Verify slider value changed
  const sliderValue = await slider.getValue();
  const numValue = parseFloat(sliderValue);
  t.is(numValue, 0.5, 'Slider value should be 0.5 after adjustment');

  // Test mute functionality
  const speakerIcon = await mixerItem.$('.icon-speaker');
  t.true(await speakerIcon.isExisting());

  // Click speaker icon to mute
  await speakerIcon.click();

  // Verify muted state
  const mixerItemClass = await mixerItem.getAttribute('class');
  t.true(mixerItemClass?.includes('muted') ?? false, 'Mixer item should have muted class');
  t.true(await mixerItem.$('.icon-mute').isExisting(), 'Mute icon should be visible');
  t.false(await speakerIcon.isExisting(), 'Speaker icon should be hidden');

  // Click mute icon to unmute
  const muteIcon = await mixerItem.$('.icon-mute');
  await muteIcon.click();

  // Verify unmuted state
  const mixerItemClassAfter = await mixerItem.getAttribute('class');
  t.false(mixerItemClassAfter?.includes('muted') ?? false, 'Mixer item should not have muted class');
  t.true(await speakerIcon.isExisting(), 'Speaker icon should be visible');
  t.false(await muteIcon.isExisting(), 'Mute icon should be hidden');
});
