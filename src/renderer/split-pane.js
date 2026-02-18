/**
 * SplitPane — Reusable draggable split pane component.
 *
 * Usage:
 *   const sp = new SplitPane({
 *     container: document.getElementById('wrapper'),
 *     direction: 'horizontal',  // 'horizontal' (left/right) | 'vertical' (top/bottom)
 *     defaultSplit: 0.33,       // fraction for first pane
 *     minFirst: 100,            // minimum px for first pane
 *     minSecond: 100,           // minimum px for second pane
 *     collapseSecond: false,    // collapse second pane when empty
 *   });
 *
 *   sp.firstPane   — DOM element for first pane content
 *   sp.secondPane  — DOM element for second pane content
 *   sp.setSplit(ratio)  — programmatic resize
 *   sp.setCollapsed(bool)  — show/hide second pane
 */

class SplitPane {
  constructor(opts) {
    this.container = opts.container;
    this.direction = opts.direction || 'horizontal';
    this.split = opts.defaultSplit || 0.5;
    this.minFirst = opts.minFirst || 80;
    this.minSecond = opts.minSecond || 80;
    this.collapseSecond = opts.collapseSecond || false;
    this._collapsed = false;
    this._dragging = false;

    this._build();
    this._attachEvents();

    // Initial layout
    if (this.collapseSecond) {
      this._collapsed = true;
      this._applyCollapsed();
    } else {
      this._applyLayout();
    }
  }

  _build() {
    this.el = document.createElement('div');
    this.el.className = 'split-pane ' + this.direction;

    this.firstPane = document.createElement('div');
    this.firstPane.className = 'split-pane-first';

    this.handle = document.createElement('div');
    this.handle.className = 'split-pane-handle';

    this.secondPane = document.createElement('div');
    this.secondPane.className = 'split-pane-second';

    this.el.appendChild(this.firstPane);
    this.el.appendChild(this.handle);
    this.el.appendChild(this.secondPane);

    this.container.appendChild(this.el);
  }

  _attachEvents() {
    this.handle.addEventListener('mousedown', (e) => this._onDragStart(e));

    this._onDragMoveBound = (e) => this._onDragMove(e);
    this._onDragEndBound = () => this._onDragEnd();
  }

  _onDragStart(e) {
    if (this._collapsed) return;
    e.preventDefault();
    this._dragging = true;
    this.handle.classList.add('dragging');
    document.body.classList.add('split-pane-dragging');
    if (this.direction === 'vertical') {
      document.body.classList.add('vertical');
    }
    document.addEventListener('mousemove', this._onDragMoveBound);
    document.addEventListener('mouseup', this._onDragEndBound);
  }

  _onDragMove(e) {
    if (!this._dragging) return;
    requestAnimationFrame(() => {
      const rect = this.el.getBoundingClientRect();
      let ratio;
      if (this.direction === 'horizontal') {
        const x = e.clientX - rect.left;
        ratio = x / rect.width;
      } else {
        const y = e.clientY - rect.top;
        ratio = y / rect.height;
      }
      this._setSplitClamped(ratio);
    });
  }

  _onDragEnd() {
    this._dragging = false;
    this.handle.classList.remove('dragging');
    document.body.classList.remove('split-pane-dragging', 'vertical');
    document.removeEventListener('mousemove', this._onDragMoveBound);
    document.removeEventListener('mouseup', this._onDragEndBound);
  }

  _setSplitClamped(ratio) {
    const rect = this.el.getBoundingClientRect();
    const total = this.direction === 'horizontal' ? rect.width : rect.height;
    if (total === 0) return;

    const minFirstRatio = this.minFirst / total;
    const minSecondRatio = this.minSecond / total;
    const maxRatio = 1 - minSecondRatio;

    this.split = Math.max(minFirstRatio, Math.min(maxRatio, ratio));
    this._applyLayout();
    this._fireResize();
  }

  _applyLayout() {
    const pct = (this.split * 100).toFixed(4);
    const handleSize = this.direction === 'horizontal' ? '1px' : '1px';

    this.firstPane.style.flexBasis = 'calc(' + pct + '% - ' + handleSize + ')';
    this.firstPane.style.flexGrow = '0';
    this.firstPane.style.flexShrink = '0';

    this.secondPane.style.flexBasis = '0';
    this.secondPane.style.flexGrow = '1';
    this.secondPane.style.flexShrink = '1';

    this.handle.style.display = '';
    this.secondPane.style.display = '';
  }

  _applyCollapsed() {
    this.firstPane.style.flexBasis = '100%';
    this.firstPane.style.flexGrow = '1';
    this.firstPane.style.flexShrink = '0';

    this.handle.style.display = 'none';
    this.secondPane.style.display = 'none';
  }

  _fireResize() {
    this.el.dispatchEvent(new CustomEvent('resize', {
      detail: { split: this.split, direction: this.direction }
    }));
  }

  /** Programmatically set the split ratio (0-1). */
  setSplit(ratio) {
    this._setSplitClamped(ratio);
  }

  /** Collapse or expand the second pane. */
  setCollapsed(collapsed) {
    this._collapsed = collapsed;
    if (collapsed) {
      this._applyCollapsed();
    } else {
      this._applyLayout();
    }
    this._fireResize();
  }

  /** Returns true if the second pane is collapsed. */
  get collapsed() {
    return this._collapsed;
  }
}
