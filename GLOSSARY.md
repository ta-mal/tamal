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

**Member**:
A person with their own account (an email) who enters a Tenant with a role and access to its Locations. A Member can also be a Staff (with a PIN).
_Avoid_: User, account

**Utilidad**:
What the owner keeps in a period: sales minus cost of goods, waste, inventory shortages, expenses, payroll and card fees (`net_profit`). The screen shows it as "Utilidad de operación", and below zero as "Pérdida de operación". "Utilidad bruta" is before expenses and payroll, and before card fees unless its label says "con comisión de tarjeta".
_Avoid_: Ganancia, "ganaste" (on screen), "utilidad negativa", margen (that is a percentage of sales, not pesos), ingreso
