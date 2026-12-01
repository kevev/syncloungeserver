// Input validation for data received from clients.
// Every value coming from a socket is untrusted, so handlers only ever see the
// sanitized values produced here.

export const MAX_ROOM_ID_LENGTH = 128;
export const MAX_USERNAME_LENGTH = 64;
export const MAX_THUMB_LENGTH = 2048;
export const MAX_PRODUCT_LENGTH = 128;
export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_MEDIA_STRING_LENGTH = 512;
export const MAX_SOCKET_ID_LENGTH = 64;

const PLAYER_STATES = ['playing', 'paused', 'buffering', 'stopped'];

// Strip ASCII control characters (including newlines) so values can't break log lines or UI
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export class ValidationError extends Error {}

export const isPlainObject = (value) => value !== null && typeof value === 'object'
  && !Array.isArray(value);

export const requireObject = (value) => {
  if (!isPlainObject(value)) {
    throw new ValidationError('Expected an object');
  }

  return value;
};

export const cleanString = (value, maxLength) => {
  if (typeof value !== 'string') {
    return null;
  }

  return value.replace(CONTROL_CHARS, '').slice(0, maxLength);
};

export const requireString = (value, maxLength) => {
  const cleaned = cleanString(value, maxLength);
  if (cleaned === null || cleaned.trim().length === 0) {
    throw new ValidationError('Expected a non-empty string');
  }

  return cleaned;
};

export const requireBoolean = (value) => {
  if (typeof value !== 'boolean') {
    throw new ValidationError('Expected a boolean');
  }

  return value;
};

export const finiteNumberOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);

export const cleanPlayerState = ({
  state, time, duration, playbackRate,
}) => ({
  state: PLAYER_STATES.includes(state) ? state : 'stopped',
  time: finiteNumberOr(time, 0),
  duration: finiteNumberOr(duration, 0),
  playbackRate: finiteNumberOr(playbackRate, 0),
});

// Only keep the media fields the web client actually sends and uses
export const cleanMedia = (media) => {
  if (!isPlainObject(media)) {
    return null;
  }

  const cleaned = {};
  ['title', 'type', 'grandparentTitle', 'parentTitle', 'ratingKey', 'machineIdentifier']
    .forEach((key) => {
      const value = typeof media[key] === 'number' ? String(media[key]) : media[key];
      const str = cleanString(value, MAX_MEDIA_STRING_LENGTH);
      if (str !== null) {
        cleaned[key] = str;
      }
    });

  if (Number.isInteger(media.mediaIndex) && media.mediaIndex >= 0) {
    cleaned.mediaIndex = media.mediaIndex;
  }

  return cleaned;
};

// Plex avatars are served from plex.tv. Only allowing those means a room member can't set an
// avatar URL on their own server to log the IP addresses of everyone else in the room.
export const isPlexAvatarUrl = (str) => {
  let parsed;
  try {
    parsed = new URL(str);
  } catch (e) {
    return false;
  }

  return parsed.protocol === 'https:'
    && parsed.port === ''
    && parsed.username === ''
    && parsed.password === ''
    && (parsed.hostname === 'plex.tv' || parsed.hostname.endsWith('.plex.tv'));
};

export const cleanThumb = (thumb) => {
  const str = cleanString(thumb, MAX_THUMB_LENGTH);
  return str && isPlexAvatarUrl(str) ? str : null;
};

export const cleanUsername = (username) => {
  const str = cleanString(username, MAX_USERNAME_LENGTH);
  return str && str.trim().length > 0 ? str.trim() : 'Guest';
};
