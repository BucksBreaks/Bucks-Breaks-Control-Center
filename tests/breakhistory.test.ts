import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Db } from '../src/db.js';
import * as B from '../src/boxbreak.js';
import { breakHistory } from '../src/history.js';
import { freshDb } from './helpers.js';

let db: Db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db.end(); });

const spot = (b: any, code: string) => b.spots.find((s: any) => s.code === code);

describe('break history', () => {
  it('keeps every box break of the night with owners and hits; newest first', async () => {
    const a = await B.assignTeam(db, 't', { team: 'BUF', buyer: 'amy', how: 'bought', payment: 'offplatform', price: 40 });
    await B.assignTeam(db, 't', { team: 'KC', buyer: 'bob', how: 'bought', payment: 'other', price: 50 });
    await B.setHits(db, 't', a.id, 'Allen auto #c, Cook paint');
    await B.newBoxBreak(db, 't');
    await B.assignTeam(db, 't', { team: 'BUF', buyer: 'cara', how: 'bought', payment: 'offplatform', price: 40 });
    await B.newBoxBreak(db, 't');
    await B.closeLastBreak(db, 't');
    await B.assignTeam(db, 't', { team: 'DAL', buyer: 'dan', how: 'bought', payment: 'other', price: 30 });
    await B.assignTeam(db, 't', { team: 'NFC East', buyer: 'eve', how: 'bought', payment: 'other', price: 90, kind: 'divisions' });

    const h = await breakHistory(db);
    expect(h.nights).toHaveLength(1);
    expect(h.nights[0].breaks).toBe(4);
    expect(h.breaks.map((b) => `${b.kind} ${b.seq} ${b.state}`)).toEqual(['divisions 1 Selling', 'teams 3 Selling', 'teams 2 Done', 'teams 1 Done']);
    const first = h.breaks[3];
    expect(first.spots).toHaveLength(32);
    expect(spot(first, 'BUF')).toMatchObject({ buyer: 'amy', how: 'Off-platform', price: 40, hits: 'Allen auto #c, Cook paint' });
    expect(spot(first, 'KC').buyer).toBe('bob');
    expect(spot(first, 'DAL').buyer).toBeNull();
    expect(spot(h.breaks[2], 'BUF').buyer).toBe('cara');
    expect(spot(h.breaks[1], 'DAL').buyer).toBe('dan');
    expect(h.breaks[0].spots).toHaveLength(8);
    expect(spot(h.breaks[0], 'NFC East').buyer).toBe('eve');
    expect(h.breaks[3].endedAt).not.toBeNull();
    expect(h.breaks[0].endedAt).toBeNull();
  });

  it('marks the last break still being ripped, and a removed team is not listed', async () => {
    const x = await B.assignTeam(db, 't', { team: 'SEA', buyer: 'gone', how: 'bought', payment: 'other', price: 30 });
    await B.removeTeam(db, 't', x.id);
    await B.assignTeam(db, 't', { team: 'SEA', buyer: 'kept', how: 'bought', payment: 'other', price: 30 });
    await B.newBoxBreak(db, 't');
    const h = await breakHistory(db);
    expect(h.breaks.map((b) => b.state)).toEqual(['Ripping']);
    expect(spot(h.breaks[0], 'SEA').buyer).toBe('kept');
    expect((await breakHistory(db, '2001-01-01')).breaks).toEqual([]);
  });
});

describe('break history, spots sold on earlier days', () => {
  it('files a break under the night it was ripped, not the night its first spot sold', async () => {
    const a = await B.assignTeam(db, 't', { team: 'BUF', buyer: 'early', how: 'bought', payment: 'other', price: 40 });
    await db.query(`update team_sales set created_at = now() - interval '3 days' where id = $1`, [a.id]);
    await B.assignTeam(db, 't', { team: 'KC', buyer: 'tonight', how: 'bought', payment: 'other', price: 40 });
    await B.newBoxBreak(db, 't');
    const o = await B.assignTeam(db, 't', { team: 'DAL', buyer: 'presold', how: 'bought', payment: 'other', price: 40 });
    await db.query(`update team_sales set created_at = now() - interval '2 days' where id = $1`, [o.id]);
    const h = await breakHistory(db);
    expect(h.nights).toHaveLength(1);
    expect(h.breaks.map((b) => `${b.seq} ${b.state}`)).toEqual(['2 Selling', '1 Ripping']);
    expect(spot(h.breaks[1], 'BUF').buyer).toBe('early');
    expect(spot(h.breaks[0], 'DAL').buyer).toBe('presold');
  });
});
