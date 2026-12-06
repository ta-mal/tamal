# Tamal

A POS and ERP for restaurants: the POS takes orders and payments at a location, the ERP keeps inventory, costing and finance for the business.

## Language

**Tenant**:
The business that pays for Tamal: one owner account and everything under it.
_Avoid_: Restaurant (outside the UI), account, company, customer

**Location**:
One physical branch of a Tenant, with its own floor, shifts and devices. A Tenant has one or more Locations.
_Avoid_: Branch, store, sucursal, restaurant

**Staff**:
A person who works for a Tenant, with a role and access to one or more of that Tenant's Locations. A Staff never belongs to two Tenants.
_Avoid_: User, employee, worker
