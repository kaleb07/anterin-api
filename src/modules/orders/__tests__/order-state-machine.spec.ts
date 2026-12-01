import type { OrderStatus } from '@/infrastructure/prisma/generated/enums';
import {
  type OrderAction,
  type OrderActor,
  ACTIVE_STATUSES,
  IllegalTransitionError,
  TERMINAL_STATUSES,
  TRANSITIONS,
  availableActions,
  canCustomerCancel,
  nextStatus,
} from '../order-state-machine';

const ALL: OrderStatus[] = [...ACTIVE_STATUSES, ...TERMINAL_STATUSES];
const ACTIONS = Object.keys(TRANSITIONS) as OrderAction[];

describe('order state machine', () => {
  it.each<[OrderStatus, OrderAction, OrderActor, OrderStatus]>([
    ['PENDING_MERCHANT', 'ACCEPT', 'MERCHANT', 'ACCEPTED'],
    ['PENDING_MERCHANT', 'REJECT', 'MERCHANT', 'REJECTED'],
    ['PENDING_MERCHANT', 'AUTO_CANCEL', 'SYSTEM', 'AUTO_CANCELLED'],
    ['PENDING_MERCHANT', 'CANCEL', 'CUSTOMER', 'CANCELLED_BY_CUSTOMER'],
    ['ACCEPTED', 'CANCEL', 'CUSTOMER', 'CANCELLED_BY_CUSTOMER'],
    ['ACCEPTED', 'START_COOKING', 'MERCHANT', 'COOKING'],
    ['COOKING', 'MARK_READY', 'MERCHANT', 'READY'],
    ['READY', 'HAND_OVER', 'MERCHANT', 'PICKED_UP'],
    ['READY', 'PICK_UP', 'COURIER', 'PICKED_UP'],
    ['PICKED_UP', 'DELIVER', 'COURIER', 'DELIVERED'],
  ])('%s --%s(%s)--> %s', (from, action, actor, to) => {
    expect(nextStatus(from, action, actor)).toBe(to);
  });

  it('pelanggan tidak bisa membatalkan sejak mulai dimasak', () => {
    for (const s of ['COOKING', 'READY', 'PICKED_UP', 'DELIVERED'] as const) {
      expect(canCustomerCancel(s)).toBe(false);
      expect(() => nextStatus(s, 'CANCEL', 'CUSTOMER')).toThrow(IllegalTransitionError);
    }
    expect(canCustomerCancel('PENDING_MERCHANT')).toBe(true);
    expect(canCustomerCancel('ACCEPTED')).toBe(true);
  });

  it('status akhir tidak punya transisi keluar', () => {
    for (const s of TERMINAL_STATUSES) {
      for (const a of ACTIONS) {
        expect(() => nextStatus(s, a, TRANSITIONS[a].actor)).toThrow(IllegalTransitionError);
      }
    }
  });

  it('aktor yang salah selalu ditolak, walau statusnya cocok', () => {
    const actors: OrderActor[] = ['CUSTOMER', 'MERCHANT', 'COURIER', 'SYSTEM', 'ADMIN'];
    for (const a of ACTIONS) {
      for (const actor of actors.filter((x) => x !== TRANSITIONS[a].actor)) {
        const e = (() => {
          try {
            nextStatus(TRANSITIONS[a].from[0], a, actor);
          } catch (err) {
            return err as IllegalTransitionError;
          }
          return null;
        })();
        expect(e?.reason).toBe('ACTOR');
      }
    }
  });

  it('tidak ada lompatan status (setiap status hanya punya transisi yang ada di tabel)', () => {
    let legal = 0;
    for (const s of ALL) {
      for (const a of ACTIONS) {
        try {
          nextStatus(s, a, TRANSITIONS[a].actor);
          legal++;
        } catch {
          /* ilegal */
        }
      }
    }
    expect(legal).toBe(16);
  });

  it('availableActions untuk tombol FE', () => {
    expect(availableActions('PENDING_MERCHANT', 'MERCHANT').sort()).toEqual(['ACCEPT', 'REJECT']);
    expect(availableActions('ACCEPTED', 'CUSTOMER')).toEqual(['CANCEL']);
    expect(availableActions('COOKING', 'CUSTOMER')).toEqual([]);
    expect(availableActions('PICKED_UP', 'COURIER')).toEqual(['DELIVER']);
    expect(availableActions('READY', 'COURIER')).toEqual(['PICK_UP']);
    expect(availableActions('READY', 'MERCHANT')).toEqual(['HAND_OVER']);
  });
});
