import { damp, moveToward } from '../math/ease';

/**
 * VisualStateController — máquina de estados com mistura contínua.
 *
 * Cada estado define um conjunto de parâmetros; o controlador mantém um peso suave por estado
 * e entrega a média ponderada. Não há corte: trocar de estado é interpolar pesos, e os motores
 * só enxergam `params` já misturados. Serve às duas telas (esfera e rede neural).
 */
export class VisualStateController<S extends string, P extends Record<string, number>> {
  state: S;
  readonly weights: Record<S, number>;
  readonly params: P;
  private keys: S[];
  private pkeys: (keyof P)[];
  onChange?: (next: S, prev: S) => void;
  /** tempo de entrada (s) por estado — quanto menor, mais rápido o estado assume */
  tau: Partial<Record<S, number>> = {};
  defaultTau = 0.55;

  constructor(private table: Record<S, P>, initial: S) {
    this.state = initial;
    this.keys = Object.keys(table) as S[];
    this.pkeys = Object.keys(table[initial]) as (keyof P)[];
    this.weights = {} as Record<S, number>;
    for (const k of this.keys) this.weights[k] = k === initial ? 1 : 0;
    this.params = { ...table[initial] };
  }

  setState(next: S) {
    if (next === this.state) return;
    const prev = this.state;
    this.state = next;
    this.onChange?.(next, prev);
  }

  update(dt: number) {
    let sum = 0;
    for (const k of this.keys) {
      const goal = k === this.state ? 1 : 0;
      const tau = goal === 1 ? (this.tau[k] ?? this.defaultTau) : this.defaultTau * 0.9;
      this.weights[k] = damp(this.weights[k], goal, 1 / tau, dt);
      sum += this.weights[k];
    }
    if (sum < 1e-6) return;
    for (const pk of this.pkeys) {
      let v = 0;
      for (const k of this.keys) v += (this.weights[k] / sum) * this.table[k][pk];
      (this.params as Record<keyof P, number>)[pk] = v;
    }
  }
}

/**
 * Ciclo de desintegração/reconstrução (estado Disperse):
 * dissolve → mantém → reconstrói → descansa → repete enquanto o estado estiver ativo.
 * Ao sair do estado no meio do ciclo, a reconstrução termina sozinha (nunca fica "quebrado").
 */
export class DisperseCycle {
  env = 0;
  phase: 'out' | 'hold' | 'in' | 'rest' = 'in';
  private timer = 0;
  active = false;

  start() {
    this.active = true;
    this.phase = 'out';
    this.timer = 0;
  }
  stop() {
    this.active = false;
    this.phase = 'in';
  }

  /** `speed` multiplica a velocidade de reconstrução (Procedural Lab). */
  update(dt: number, speed = 1) {
    if (!this.active) {
      this.env = moveToward(this.env, 0, dt * 0.45 * speed);
      return;
    }
    switch (this.phase) {
      case 'out':
        this.env = moveToward(this.env, 1, dt * 0.62);
        if (this.env >= 1) (this.phase = 'hold'), (this.timer = 0);
        break;
      case 'hold':
        this.timer += dt;
        if (this.timer > 1.1) this.phase = 'in';
        break;
      case 'in':
        this.env = moveToward(this.env, 0, dt * 0.4 * speed);
        if (this.env <= 0) (this.phase = 'rest'), (this.timer = 0);
        break;
      case 'rest':
        this.timer += dt;
        if (this.timer > 1.6) this.phase = 'out';
        break;
    }
  }
}
