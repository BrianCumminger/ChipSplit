import './style.css';
import { SongAnalyzer } from './analysis/analyzer.ts';
import { GmeAudioPlayer } from './audio/player.ts';
import { mountPlayerView } from './ui/player-view/index.ts';
import { APP_VERSION } from './version.ts';

const versionEl = document.querySelector<HTMLElement>('[data-app-version]');
if (versionEl) {
  versionEl.textContent = `build ${APP_VERSION}`;
}

const mountEl = document.querySelector<HTMLElement>('#view-player');

if (mountEl) {
  const player = new GmeAudioPlayer();
  const analyzer = new SongAnalyzer();
  mountPlayerView(mountEl, { player, analyzer });
}
