package placeables

// RepairTarget is the generic repair target contract shared with future T23
// repair tools/vehicles. T24 placeable fortifications implement it; future
// repair systems can reuse the same range/rate/apply contract without
// depending on concrete room entity types.
type RepairTarget interface {
	RepairID() uint32
	RepairKind() string
	RepairHealth() (current, max int)
	RepairRange() float64
	RepairRate() float64
	Repairable() bool
	ApplyRepair(amount int) (current int, completed bool)
}
