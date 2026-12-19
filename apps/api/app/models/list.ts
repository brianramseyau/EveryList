import { ListSchema } from '#database/schema'
import { belongsTo, column, hasMany, manyToMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany, ManyToMany } from '@adonisjs/lucid/types/relations'
import User from '#models/user'
import Category from '#models/category'
import Item from '#models/item'
import Store from '#models/store'
import FavoriteItem from '#models/favorite_item'
import ListMember from '#models/list_member'
import Folder from '#models/folder'

export default class List extends ListSchema {
  // SQLite has no native boolean type — better-sqlite3 round-trips this
  // column as 0/1 unless explicitly cast.
  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare archived: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare badgeExcluded: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useCategories: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useCategoryLearning: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useShops: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useFavorites: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useRecent: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useQuantity: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare usePrice: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare showStoreInList: boolean

  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare showPriceInList: boolean

  // Defaults to false server-side (unlike the flags above, which default true) —
  // deadlines are a todos-style feature, not useful on shopping lists. Missing/
  // undefined therefore reads as OFF everywhere on the frontend (`=== true`).
  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useDeadline: boolean

  // Defaults to false server-side, like `useDeadline` above — a todos-style
  // feature that doesn't fit a shopping list. Missing/undefined reads as OFF
  // everywhere on the frontend (`=== true`).
  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useSubtasks: boolean

  // Defaults to false server-side, like `useDeadline` above — auto-completing
  // a parent item is a behavior change, not just visibility, so it shouldn't
  // silently kick in for existing lists. Missing/undefined reads as OFF
  // everywhere on the frontend (`=== true`).
  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useSubtaskAutoComplete: boolean

  // Defaults to false server-side — tapping the whole row to check off is an
  // opt-in shortcut; unchecked rows are checkbox-only unless this is true.
  // Missing/undefined reads as OFF everywhere on the frontend (`=== true`).
  @column({ consume: (value: unknown) => Boolean(value), prepare: (value: boolean) => value })
  declare useRowTapCheck: boolean

  @belongsTo(() => User, { foreignKey: 'ownerId' })
  declare owner: BelongsTo<typeof User>

  @belongsTo(() => Folder, { foreignKey: 'folderId' })
  declare folder: BelongsTo<typeof Folder>

  @hasMany(() => Category, { foreignKey: 'listId' })
  declare categories: HasMany<typeof Category>

  @hasMany(() => Item, { foreignKey: 'listId' })
  declare items: HasMany<typeof Item>

  @hasMany(() => FavoriteItem, { foreignKey: 'listId' })
  declare favoriteItems: HasMany<typeof FavoriteItem>

  @hasMany(() => ListMember, { foreignKey: 'listId' })
  declare members: HasMany<typeof ListMember>

  @manyToMany(() => Store, {
    pivotTable: 'list_stores',
    localKey: 'id',
    pivotForeignKey: 'list_id',
    relatedKey: 'id',
    pivotRelatedForeignKey: 'store_id',
  })
  declare stores: ManyToMany<typeof Store>
}
