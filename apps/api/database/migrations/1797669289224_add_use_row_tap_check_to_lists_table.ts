import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'lists'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      // Defaults to false and deliberately no backfill: this is a hard change
      // back to the original checkbox-only check-off behavior for every list,
      // existing or new (see foundational/PLAN_39_PHASE_CHECKBOX_ONLY_DEFAULT.md).
      // Plain boolean add — no FK/table rebuild and no data migration.
      table.boolean('use_row_tap_check').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('use_row_tap_check')
    })
  }
}
