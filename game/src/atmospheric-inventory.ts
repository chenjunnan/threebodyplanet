import type { Scenario } from './api';

export function vacuumArchive(scenario:Pick<Scenario,'pressure_pa'|'atmospheric_inventory_status'>){
  return (scenario.atmospheric_inventory_status ?? (scenario.pressure_pa===0?'VACUUM':null))==='VACUUM';
}
