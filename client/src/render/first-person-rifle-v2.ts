/**
 * V2 export path kept for API/test compatibility. The default first-person
 * rifle rig is now the V3 rebuild in `first-person-rifle-v3.ts`.
 */
export {
  createHiDetailRifleRig,
  type PreparedV3Rifle as PreparedV2Rifle,
  type V3RifleLayout as V2RifleLayout,
  type V3RiflePose as V2RiflePose,
} from './first-person-rifle-v3';
