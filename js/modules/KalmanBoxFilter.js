/**
 * Lookiale v4.0.0 — KalmanBoxFilter
 * Filtro di Kalman a velocità costante per bounding box (modello SORT / ByteTrack).
 * Stato x = [cx, cy, s, r, vx, vy, vs]^T
 *   cx, cy : centro del box (px o coordinate normalizzate)
 *   s      : area (scale = w * h)
 *   r      : aspect ratio (w / h), assunto costante nel passo di predizione
 *   vx, vy : velocità del centro (px/s o unità/frame)
 *   vs     : variazione dell'area (indica avvicinamento/allontanamento)
 * Misura z = [cx, cy, s, r]^T
 */

function zeros(rows, cols) {
  return Array.from({ length: rows }, () => new Float64Array(cols));
}

function identity(n) {
  const m = zeros(n, n);
  for (let i = 0; i < n; i++) m[i][i] = 1;
  return m;
}

function matMul(A, B) {
  const r = A.length;
  const k = A[0].length;
  const c = B[0].length;
  const out = zeros(r, c);
  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) {
      let sum = 0;
      for (let t = 0; t < k; t++) sum += A[i][t] * B[t][j];
      out[i][j] = sum;
    }
  }
  return out;
}

function matTranspose(A) {
  const r = A.length;
  const c = A[0].length;
  const out = zeros(c, r);
  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) out[j][i] = A[i][j];
  }
  return out;
}

function matAdd(A, B) {
  const r = A.length;
  const c = A[0].length;
  const out = zeros(r, c);
  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) out[i][j] = A[i][j] + B[i][j];
  }
  return out;
}

function matSub(A, B) {
  const r = A.length;
  const c = A[0].length;
  const out = zeros(r, c);
  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) out[i][j] = A[i][j] - B[i][j];
  }
  return out;
}

/**
 * Inversione matrice quadrata via Gauss-Jordan con pivoting parziale.
 */
function matInv(M) {
  const n = M.length;
  const A = M.map((row, i) => {
    const aug = new Float64Array(n * 2);
    for (let j = 0; j < n; j++) aug[j] = row[j];
    aug[n + i] = 1;
    return aug;
  });

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(A[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(A[r][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-12) {
      // Regolarizzazione leggera per evitare singolarità numerica
      A[col][col] = A[col][col] >= 0 ? 1e-9 : -1e-9;
    } else if (pivotRow !== col) {
      const tmp = A[col];
      A[col] = A[pivotRow];
      A[pivotRow] = tmp;
    }
    const pivot = A[col][col];
    for (let j = 0; j < n * 2; j++) A[col][j] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = A[r][col];
      for (let j = 0; j < n * 2; j++) A[r][j] -= factor * A[col][j];
    }
  }

  return A.map((row) => Float64Array.from(row.subarray(n)));
}

export function xyxyToZ(bbox) {
  const [x1, y1, x2, y2] = bbox;
  const w = Math.max(1e-3, x2 - x1);
  const h = Math.max(1e-3, y2 - y1);
  const cx = x1 + w * 0.5;
  const cy = y1 + h * 0.5;
  const s = w * h;
  const r = w / h;
  return [cx, cy, s, r];
}

export function zToXyxy(state) {
  const cx = state[0];
  const cy = state[1];
  const s = Math.max(1e-4, state[2]);
  const r = Math.max(0.05, Math.min(20, state[3]));
  const w = Math.sqrt(s * r);
  const h = s / Math.max(1e-4, w);
  return [cx - w * 0.5, cy - h * 0.5, cx + w * 0.5, cy + h * 0.5];
}

export class KalmanBoxFilter {
  /**
   * @param {number[]} initialBbox - [x1, y1, x2, y2]
   * @param {object} [options]
   */
  constructor(initialBbox, options = {}) {
    this.dimX = 7;
    this.dimZ = 4;

    this.processNoisePos = options.processNoisePos ?? 0.05;
    this.processNoiseVel = options.processNoiseVel ?? 0.00625;
    this.measurementNoise = options.measurementNoise ?? 0.05;

    const z0 = xyxyToZ(initialBbox);
    this.x = new Float64Array([z0[0], z0[1], z0[2], z0[3], 0, 0, 0]);

    // Matrice di osservazione H (4x7)
    this.H = zeros(4, 7);
    for (let i = 0; i < 4; i++) this.H[i][i] = 1;
    this.Ht = matTranspose(this.H);

    // Covarianza iniziale P scalata sulla dimensione reale del box
    const s0 = Math.max(100, z0[2]);
    const posStd0 = Math.max(3, 0.04 * Math.sqrt(s0));
    const areaStd0 = Math.max(25, 0.12 * s0);
    this.P = identity(7);
    this.P[0][0] = posStd0 * posStd0;
    this.P[1][1] = posStd0 * posStd0;
    this.P[2][2] = areaStd0 * areaStd0;
    this.P[3][3] = 0.04;
    this.P[4][4] = Math.max(100, (0.20 * Math.sqrt(s0)) ** 2);
    this.P[5][5] = Math.max(100, (0.20 * Math.sqrt(s0)) ** 2);
    this.P[6][6] = Math.max(1000, (0.35 * s0) ** 2);

    // Rumore di misura R base (aggiornato dinamicamente su s corrente in _buildR)
    this.R = this._buildR(s0);

    this.I = identity(7);
    this.lastDt = 1.0;
    this.age = 0;
  }

  _buildF(dt) {
    const F = identity(7);
    F[0][4] = dt;
    F[1][5] = dt;
    F[2][6] = dt;
    return F;
  }

  _buildR(scale) {
    const sRef = Math.max(100, scale);
    const stdPos = Math.max(2, this.measurementNoise * Math.sqrt(sRef));
    const stdArea = Math.max(25, this.measurementNoise * 1.4 * sRef);
    const stdRatio = Math.max(0.05, this.measurementNoise * 1.5);
    const R = identity(4);
    R[0][0] = stdPos * stdPos;
    R[1][1] = stdPos * stdPos;
    R[2][2] = stdArea * stdArea;
    R[3][3] = stdRatio * stdRatio;
    return R;
  }

  _buildQ(dt) {
    const step = Math.max(0.2, dt);
    const sRef = Math.max(100, this.x[2]);
    const posStd = this.processNoisePos * Math.sqrt(sRef) * Math.sqrt(step);
    const velStd = this.processNoiseVel * Math.sqrt(sRef) * step * 2.5;
    const areaStd = this.processNoisePos * sRef * 0.4 * Math.sqrt(step);
    const areaVelStd = this.processNoiseVel * sRef * 1.5 * step;
    const Q = identity(7);
    Q[0][0] = posStd * posStd;
    Q[1][1] = posStd * posStd;
    Q[2][2] = areaStd * areaStd;
    Q[3][3] = Math.max(1e-4, (this.processNoisePos * 0.2) ** 2 * step);
    Q[4][4] = velStd * velStd;
    Q[5][5] = velStd * velStd;
    Q[6][6] = areaVelStd * areaVelStd;
    return Q;
  }

  /**
   * Passo di predizione a tempo discreto con intervallo dt (normalizzato a frame).
   * @param {number} [dt=1]
   * @returns {number[]} bbox predetto [x1, y1, x2, y2]
   */
  predict(dt = 1) {
    const step = Math.max(0.1, Math.min(5, dt));
    this.lastDt = step;
    const F = this._buildF(step);
    const Q = this._buildQ(step);

    // Impedisce scala negativa in predizione
    if (this.x[2] + this.x[6] * step <= 1e-3) {
      this.x[6] = 0;
    }

    const nextX = new Float64Array(7);
    for (let i = 0; i < 7; i++) {
      let sum = 0;
      for (let j = 0; j < 7; j++) sum += F[i][j] * this.x[j];
      nextX[i] = sum;
    }
    nextX[2] = Math.max(1e-3, nextX[2]);
    this.x = nextX;

    this.P = matAdd(matMul(matMul(F, this.P), matTranspose(F)), Q);
    this.age += 1;
    return this.getBox();
  }

  /**
   * Passo di aggiornamento (forma di Joseph per stabilità numerica di P).
   * @param {number[]} bbox - [x1, y1, x2, y2]
   * @returns {number[]} bbox filtrato [x1, y1, x2, y2]
   */
  update(bbox) {
    const z = xyxyToZ(bbox);
    // Innovazione y = z - Hx
    const y = new Float64Array(4);
    for (let i = 0; i < 4; i++) y[i] = z[i] - this.x[i];

    // Rumore di misura adattivo rispetto all'area osservata
    this.R = this._buildR(Math.max(this.x[2], z[2]));
    // Covarianza innovazione S = H P H^T + R
    const S = matAdd(matMul(matMul(this.H, this.P), this.Ht), this.R);
    const Sinv = matInv(S);

    // Guadagno di Kalman K = P H^T S^-1 (7x4)
    const K = matMul(matMul(this.P, this.Ht), Sinv);

    // Stato aggiornato x = x + K y
    for (let i = 0; i < 7; i++) {
      let delta = 0;
      for (let j = 0; j < 4; j++) delta += K[i][j] * y[j];
      this.x[i] += delta;
    }
    this.x[2] = Math.max(1e-3, this.x[2]);
    this.x[3] = Math.max(0.05, Math.min(20, this.x[3]));

    // Forma di Joseph: P = (I - KH) P (I - KH)^T + K R K^T
    const IKH = matSub(this.I, matMul(K, this.H));
    const left = matMul(matMul(IKH, this.P), matTranspose(IKH));
    const right = matMul(matMul(K, this.R), matTranspose(K));
    this.P = matAdd(left, right);

    return this.getBox();
  }

  getBox() {
    return zToXyxy(this.x);
  }

  getCenter() {
    return { x: this.x[0], y: this.x[1] };
  }

  getVelocity() {
    const scale = Math.max(1, this.x[2]);
    return {
      vx: this.x[4],
      vy: this.x[5],
      vs: this.x[6],
      // Velocità relativa di crescita dell'area: > 0 indica avvicinamento
      relativeScaleRate: this.x[6] / scale
    };
  }
}
