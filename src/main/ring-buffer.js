'use strict';

// ---------------------------------------------------------------------------
// ANSI escape code stripping
// ---------------------------------------------------------------------------
// Matches CSI sequences (\x1b[...X), OSC sequences (\x1b]...ST), and simple
// two-byte escapes (\x1bX). Covers 256-color, truecolor, cursor movement,
// and all common terminal control sequences.
const ANSI_RE = /\x1b(?:\[[0-9;?]*[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[\d;]*m|.)/g;

/**
 * A fixed-capacity ring buffer that stores terminal output lines.
 *
 * - Accepts raw PTY data (may contain partial lines, ANSI codes).
 * - Stores complete lines up to `maxLines`, dropping oldest when full.
 * - Provides clean (ANSI-stripped) text output for MCP reads.
 */
class RingBuffer {
  /**
   * @param {number} [maxLines=10000] Maximum number of lines to retain.
   */
  constructor(maxLines = 10000) {
    this._maxLines = maxLines;
    this._lines = [];       // circular storage
    this._head = 0;         // write position (next slot to overwrite)
    this._size = 0;         // current number of stored lines
    this._partial = '';     // incomplete line awaiting more data
  }

  /**
   * Push raw terminal output into the buffer.
   * Data may contain multiple lines, partial lines, and ANSI codes.
   * @param {string} data Raw PTY output chunk.
   */
  push(data) {
    // Prepend any leftover partial line from the previous push
    const text = this._partial + data;
    const parts = text.split(/\r?\n/);

    // Last element is either '' (if data ended with \n) or a partial line
    this._partial = parts.pop();

    for (let i = 0; i < parts.length; i++) {
      this._addLine(parts[i]);
    }
  }

  /**
   * Return the last N lines as an array (with ANSI codes intact).
   * @param {number} [n] Number of lines. Defaults to all stored lines.
   * @returns {string[]}
   */
  getLines(n) {
    const count = n == null ? this._size : Math.min(n, this._size);
    const result = new Array(count);

    if (this._size < this._maxLines) {
      // Buffer hasn't wrapped yet — lines are in order from index 0
      const start = this._size - count;
      for (let i = 0; i < count; i++) {
        result[i] = this._lines[start + i];
      }
    } else {
      // Buffer has wrapped — oldest line is at this._head
      const start = (this._head - count + this._maxLines) % this._maxLines;
      for (let i = 0; i < count; i++) {
        result[i] = this._lines[(start + i) % this._maxLines];
      }
    }

    return result;
  }

  /**
   * Return the last N lines joined with newlines (ANSI codes intact).
   * @param {number} [n] Number of lines.
   * @returns {string}
   */
  getText(n) {
    return this.getLines(n).join('\n');
  }

  /**
   * Return the last N lines with all ANSI escape codes stripped.
   * Suitable for MCP reads where Claude doesn't need color information.
   * @param {number} [n] Number of lines.
   * @returns {string}
   */
  getCleanText(n) {
    return this.getLines(n)
      .map((line) => line.replace(ANSI_RE, ''))
      .join('\n');
  }

  /**
   * Clear all stored lines and reset the buffer.
   */
  clear() {
    this._lines = [];
    this._head = 0;
    this._size = 0;
    this._partial = '';
  }

  /**
   * Total number of complete lines currently stored.
   * @returns {number}
   */
  get length() {
    return this._size;
  }

  // -------------------------------------------------------------------------
  // Internal
  // -------------------------------------------------------------------------

  /** @private */
  _addLine(line) {
    if (this._size < this._maxLines) {
      this._lines.push(line);
      this._size++;
    } else {
      // Overwrite the oldest line
      this._lines[this._head] = line;
      this._head = (this._head + 1) % this._maxLines;
    }
  }
}

module.exports = RingBuffer;
