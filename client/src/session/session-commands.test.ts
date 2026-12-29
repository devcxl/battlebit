import { describe, expect, it, vi } from 'vitest';
import type { GameSession } from '../net/game-client';
import { createSessionCommands } from './session-commands';

function fakeSession() {
  const calls: Array<[string, unknown[]]> = [];
  const method =
    (name: string, result: boolean | void = true) =>
    (...args: unknown[]) => {
      calls.push([name, args]);
      return result;
    };
  const session = {
    setInputBlocked: method('setInputBlocked', undefined),
    disconnect: method('disconnect', undefined),
    sendLoadout: method('sendLoadout'),
    requestRespawn: method('requestRespawn'),
    sendSquadRequest: method('sendSquadRequest'),
    sendBeaconRequest: method('sendBeaconRequest'),
    sendMedicalRequest: method('sendMedicalRequest'),
    sendChat: method('sendChat'),
    placeMarker: method('placeMarker'),
    deleteMarker: method('deleteMarker'),
    requestVehicleEnter: method('requestVehicleEnter'),
    requestVehicleExit: method('requestVehicleExit'),
    requestSeat: method('requestSeat'),
    requestCycleSeat: method('requestCycleSeat'),
    triggerVehicleHorn: method('triggerVehicleHorn'),
    requestRepairVehicle: method('requestRepairVehicle'),
    selectRPGVariant: method('selectRPGVariant'),
    setPlaceableSelection: method('setPlaceableSelection', undefined),
    requestPlacePlaceable: method('requestPlacePlaceable'),
    requestDetonateC4: method('requestDetonateC4'),
    requestRepairStart: method('requestRepairStart'),
    requestRepairStop: method('requestRepairStop'),
    setShieldActive: method('setShieldActive'),
    swingMeleeTool: method('swingMeleeTool'),
    fireGrapple: method('fireGrapple'),
    releaseGrapple: method('releaseGrapple'),
    placeAmmoKit: method('placeAmmoKit'),
    deployDrone: method('deployDrone'),
    detonateDrone: method('detonateDrone'),
    recallDrone: method('recallDrone'),
    controlDrone: method('controlDrone'),
  };
  return { session: session as unknown as GameSession, calls };
}

describe('SessionCommands 统一公共接口', () => {
  it('routes lifecycle commands through injected handlers', async () => {
    const join = vi.fn(async () => {});
    const leave = vi.fn();
    const commands = createSessionCommands(null, { join, leave });
    await commands.join('training');
    commands.leave();
    commands.cancelQueue();
    expect(join).toHaveBeenCalledWith('training');
    expect(leave).toHaveBeenCalledTimes(2);
  });

  it('is null-safe outside an active session and reports false for room commands', async () => {
    const join = vi.fn(async () => {});
    const leave = vi.fn();
    const commands = createSessionCommands(null, { join, leave });
    expect(commands.sendLoadout({} as never)).toBe(false);
    expect(commands.requestRespawn('cp-a')).toBe(false);
    expect(commands.controlDrone(1, 0, 0)).toBe(false);
    commands.setInputBlocked(true);
    commands.disconnect();
    commands.setPlaceableSelection('c4');
    expect(join).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();
  });

  it('forwards room gameplay commands to the active GameSession', () => {
    const { session, calls } = fakeSession();
    const commands = createSessionCommands(session, {
      join: async () => {},
      leave: () => {},
    });

    commands.setInputBlocked(true);
    commands.sendLoadout({ classId: 'assault' } as never);
    commands.requestRespawn('spawn-1');
    commands.sendSquadRequest(1);
    commands.sendBeaconRequest(2);
    commands.sendMedicalRequest(3);
    commands.sendChat(0, 'hi');
    commands.placeMarker(1, 2);
    commands.deleteMarker(9);
    commands.requestVehicleEnter(4);
    commands.requestVehicleExit();
    commands.requestSeat(1);
    commands.requestCycleSeat();
    commands.triggerVehicleHorn();
    commands.requestRepairVehicle(5);
    commands.selectRPGVariant('heat');
    commands.setPlaceableSelection('c4');
    commands.requestPlacePlaceable('c4');
    commands.requestDetonateC4();
    commands.requestRepairStart();
    commands.requestRepairStop();
    commands.setShieldActive(true);
    commands.swingMeleeTool('sledge_hammer');
    commands.fireGrapple();
    commands.releaseGrapple();
    commands.placeAmmoKit('ammo');
    commands.deployDrone();
    commands.detonateDrone();
    commands.recallDrone();
    commands.controlDrone(1, 2, 3);
    commands.disconnect();

    const names = calls.map(([name]) => name);
    expect(names).toContain('sendLoadout');
    expect(names).toContain('requestRespawn');
    expect(names).toContain('sendChat');
    expect(names).toContain('controlDrone');
    expect(names).toContain('setInputBlocked');
    expect(names).toContain('disconnect');
    expect(calls.find(([n]) => n === 'sendSquadRequest')?.[1]).toEqual([1, '']);
    expect(calls.find(([n]) => n === 'sendMedicalRequest')?.[1]).toEqual([3, 0]);
    expect(calls.find(([n]) => n === 'requestDetonateC4')?.[1]).toEqual([0]);
    expect(names).toHaveLength(31);
  });
});
