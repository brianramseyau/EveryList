/* eslint-disable prettier/prettier */
/// <reference path="../manifest.d.ts" />

import type { ExtractBody, ExtractErrorResponse, ExtractQuery, ExtractQueryForGet, ExtractResponse } from '@tuyau/core/types'
import type { InferInput, SimpleError } from '@vinejs/vine/types'

export type ParamValue = string | number | bigint | boolean

export interface Registry {
  'event_stream': {
    methods: ["GET","HEAD"]
    pattern: '/__transmit/events'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'subscribe': {
    methods: ["POST"]
    pattern: '/__transmit/subscribe'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'unsubscribe': {
    methods: ["POST"]
    pattern: '/__transmit/unsubscribe'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'mcp.post': {
    methods: ["POST"]
    pattern: '/mcp'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'auth.new_account.store': {
    methods: ["POST"]
    pattern: '/api/v1/auth/signup'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').signupValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').signupValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/new_account_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/new_account_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth.access_tokens.store': {
    methods: ["POST"]
    pattern: '/api/v1/auth/login'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').loginValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').loginValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/access_tokens_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/access_tokens_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth.password_reset.forgot': {
    methods: ["POST"]
    pattern: '/api/v1/auth/forgot-password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/password_reset').forgotPasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/password_reset').forgotPasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/password_reset_controller').default['forgot']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/password_reset_controller').default['forgot']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth.password_reset.reset': {
    methods: ["POST"]
    pattern: '/api/v1/auth/reset-password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/password_reset').resetPasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/password_reset').resetPasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/password_reset_controller').default['reset']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/password_reset_controller').default['reset']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth.ha_auth.login': {
    methods: ["POST"]
    pattern: '/api/v1/auth/login-with-home-assistant'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/ha_auth').haLoginValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/ha_auth').haLoginValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/ha_auth_controller').default['login']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/ha_auth_controller').default['login']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'auth.ha_auth.login_implicit': {
    methods: ["POST"]
    pattern: '/api/v1/auth/login-with-home-assistant-identity'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/ha_auth_controller').default['loginImplicit']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/ha_auth_controller').default['loginImplicit']>>>
    }
  }
  'setup.setup.status': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/setup/status'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['status']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['status']>>>
    }
  }
  'setup.setup.store': {
    methods: ["POST"]
    pattern: '/api/v1/setup'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/setup').setupValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/setup').setupValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'profile.profile.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/account/profile'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/profile_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/profile_controller').default['show']>>>
    }
  }
  'profile.profile.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/account/profile'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').updateProfileValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').updateProfileValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/profile_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'profile.access_tokens.destroy': {
    methods: ["POST"]
    pattern: '/api/v1/account/logout'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/access_tokens_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/access_tokens_controller').default['destroy']>>>
    }
  }
  'profile.access_tokens.refresh': {
    methods: ["POST"]
    pattern: '/api/v1/account/refresh'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/access_tokens_controller').default['refresh']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/access_tokens_controller').default['refresh']>>>
    }
  }
  'profile.update_password': {
    methods: ["PATCH"]
    pattern: '/api/v1/account/password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').updatePasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').updatePasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/profile_controller').default['updatePassword']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/profile_controller').default['updatePassword']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'metas.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/meta'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/metas_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/metas_controller').default['show']>>>
    }
  }
  'debug.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/debug'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/debug_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/debug_controller').default['show']>>>
    }
  }
  'adminUsers.admin_users.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/admin/users'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['index']>>>
    }
  }
  'adminUsers.admin_users.store': {
    methods: ["POST"]
    pattern: '/api/v1/admin/users'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin_user').adminCreateUserValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/admin_user').adminCreateUserValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminUsers.admin_users.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/admin/users/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin_user').adminUpdateUserValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin_user').adminUpdateUserValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminUsers.admin_users.impersonate': {
    methods: ["POST"]
    pattern: '/api/v1/admin/users/:id/impersonate'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['impersonate']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['impersonate']>>>
    }
  }
  'adminUsers.admin_users.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/admin/users/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin_users_controller').default['destroy']>>>
    }
  }
  'folders.folders.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/folders'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['index']>>>
    }
  }
  'folders.folders.store': {
    methods: ["POST"]
    pattern: '/api/v1/folders'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/folder').createFolderValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/folder').createFolderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'folders.folders.reorder': {
    methods: ["PATCH"]
    pattern: '/api/v1/folders/reorder'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/folder').reorderFoldersValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/folder').reorderFoldersValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['reorder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['reorder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'folders.folders.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/folders/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/folder').updateFolderValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/folder').updateFolderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'folders.folders.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/folders/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/folders_controller').default['destroy']>>>
    }
  }
  'lists.lists.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['index']>>>
    }
  }
  'lists.lists.store': {
    methods: ["POST"]
    pattern: '/api/v1/lists'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/list').createListValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/list').createListValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.lists.reorder': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/reorder'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/list').reorderListsValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/list').reorderListsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['reorder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['reorder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.lists.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['show']>>>
    }
  }
  'lists.lists.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/list').updateListValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/list').updateListValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.lists.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['destroy']>>>
    }
  }
  'lists.lists.widget_snapshot': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:id/widget-snapshot'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['widgetSnapshot']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/lists_controller').default['widgetSnapshot']>>>
    }
  }
  'lists.categories.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/categories'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['index']>>>
    }
  }
  'lists.categories.store': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/categories'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/category').createCategoryValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/category').createCategoryValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.categories.import': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/categories/import'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/category').importCategoriesValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/category').importCategoriesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['import']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['import']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.categories.bulk_import': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/categories/bulk-import'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/category').bulkImportCategoriesValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/category').bulkImportCategoriesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['bulkImport']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['bulkImport']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.categories.reorder': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:listId/categories/reorder'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/category').reorderCategoriesValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/category').reorderCategoriesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['reorder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['reorder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.categories.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:listId/categories/:categoryId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/category').updateCategoryValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; categoryId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/category').updateCategoryValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.categories.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:listId/categories/:categoryId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; categoryId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/categories_controller').default['destroy']>>>
    }
  }
  'lists.items.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/items'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['index']>>>
    }
  }
  'lists.items.recent': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/items/recent'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['recent']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['recent']>>>
    }
  }
  'lists.items.recent_names': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/items/recent-names'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['recentNames']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['recentNames']>>>
    }
  }
  'lists.items.categorize': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/items/categorize'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['categorize']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['categorize']>>>
    }
  }
  'lists.items.store': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/items'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/item').createItemValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/item').createItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.items.import': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/items/import'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/item').importItemsValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/item').importItemsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['import']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['import']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.items.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:listId/items/:itemId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/item').updateItemValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/item').updateItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.items.move': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:listId/items/:itemId/move'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/item').moveItemValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/item').moveItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['move']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['move']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.items.move_to_list': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/items/:itemId/move-to-list'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/item').moveItemToListValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/item').moveItemToListValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['moveToList']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['moveToList']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.items.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:listId/items/:itemId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['destroy']>>>
    }
  }
  'lists.items.restore': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/items/:itemId/restore'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['restore']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['restore']>>>
    }
  }
  'lists.items.purge': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:listId/items/:itemId/purge'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/items_controller').default['purge']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/items_controller').default['purge']>>>
    }
  }
  'lists.sub_items.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/items/:itemId/subtasks'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['index']>>>
    }
  }
  'lists.sub_items.store': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/items/:itemId/subtasks'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/sub_item').createSubItemValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/sub_item').createSubItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.sub_items.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:listId/items/:itemId/subtasks/:subtaskId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/sub_item').updateSubItemValidator)>>
      paramsTuple: [ParamValue, ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue; subtaskId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/sub_item').updateSubItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.sub_items.move': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:listId/items/:itemId/subtasks/:subtaskId/move'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/sub_item').moveSubItemValidator)>>
      paramsTuple: [ParamValue, ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue; subtaskId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/sub_item').moveSubItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['move']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['move']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.sub_items.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:listId/items/:itemId/subtasks/:subtaskId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue, ParamValue]
      params: { listId: ParamValue; itemId: ParamValue; subtaskId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sub_items_controller').default['destroy']>>>
    }
  }
  'lists.category_learnings.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/category-learnings'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/category_learnings_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/category_learnings_controller').default['index']>>>
    }
  }
  'lists.stores.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/stores'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['index']>>>
    }
  }
  'lists.stores.store': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/stores'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/store').attachStoreValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/store').attachStoreValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.stores.detach': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:listId/stores/:storeId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; storeId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['detach']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['detach']>>>
    }
  }
  'lists.favorite_items.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/favorites'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['index']>>>
    }
  }
  'lists.favorite_items.store': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/favorites'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/favorite_item').createFavoriteItemValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/favorite_item').createFavoriteItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.favorite_items.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:listId/favorites/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/favorite_item').updateFavoriteItemValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/favorite_item').updateFavoriteItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.favorite_items.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:listId/favorites/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['destroy']>>>
    }
  }
  'lists.favorite_items.add_to_list': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/favorites/:id/add-to-list'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['addToList']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/favorite_items_controller').default['addToList']>>>
    }
  }
  'lists.list_members.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/members'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['index']>>>
    }
  }
  'lists.list_members.candidates': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/members/candidates'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['candidates']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['candidates']>>>
    }
  }
  'lists.list_members.store': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/members'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/list_member').createListMemberValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/list_member').createListMemberValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.list_members.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/lists/:listId/members/:memberId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/list_member').updateListMemberRoleValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; memberId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/list_member').updateListMemberRoleValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.list_members.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:listId/members/:memberId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; memberId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_members_controller').default['destroy']>>>
    }
  }
  'lists.list_export.email': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/export/email'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/list_export').emailExportValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/list_export').emailExportValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_export_controller').default['email']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_export_controller').default['email']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.list_invites.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/lists/:listId/invites'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_invites_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_invites_controller').default['index']>>>
    }
  }
  'lists.list_invites.store': {
    methods: ["POST"]
    pattern: '/api/v1/lists/:listId/invites'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/list_invite').createListInviteValidator)>>
      paramsTuple: [ParamValue]
      params: { listId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/list_invite').createListInviteValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_invites_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_invites_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lists.list_invites.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/lists/:listId/invites/:inviteId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { listId: ParamValue; inviteId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/list_invites_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/list_invites_controller').default['destroy']>>>
    }
  }
  'tokens.personal_access_tokens.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/tokens'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['index']>>>
    }
  }
  'tokens.personal_access_tokens.store': {
    methods: ["POST"]
    pattern: '/api/v1/tokens'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/personal_access_token').createPersonalAccessTokenValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/personal_access_token').createPersonalAccessTokenValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'tokens.personal_access_tokens.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/tokens/:tokenId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/personal_access_token').updatePersonalAccessTokenValidator)>>
      paramsTuple: [ParamValue]
      params: { tokenId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/personal_access_token').updatePersonalAccessTokenValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'tokens.personal_access_tokens.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/tokens/:tokenId'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { tokenId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['destroy']>>>
    }
  }
  'alexaPreferences.alexa_preferences.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/alexa/preferences'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/alexa_preferences_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/alexa_preferences_controller').default['show']>>>
    }
  }
  'alexaPreferences.alexa_preferences.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/alexa/preferences'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/alexa_preference').updateAlexaPreferenceValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/alexa_preference').updateAlexaPreferenceValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/alexa_preferences_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/alexa_preferences_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'haLink.ha_link.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/ha-link'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/ha_link_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/ha_link_controller').default['show']>>>
    }
  }
  'haLink.ha_link.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/ha-link'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user_hass_link').updateUserHassLinkValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user_hass_link').updateUserHassLinkValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/ha_link_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/ha_link_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'personal_access_tokens.me': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/tokens/me'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['me']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/personal_access_tokens_controller').default['me']>>>
    }
  }
  'alexa.alexa': {
    methods: ["POST"]
    pattern: '/api/v1/alexa'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/alexa_controller').default['handle']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/alexa_controller').default['handle']>>>
    }
  }
  'alexa.alexa_oauth.token': {
    methods: ["POST"]
    pattern: '/api/v1/alexa/oauth/token'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/alexa_oauth').alexaOAuthTokenValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/alexa_oauth').alexaOAuthTokenValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/alexa_oauth_controller').default['token']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/alexa_oauth_controller').default['token']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'alexa.alexa_icons.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/alexa/icons/:name'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { name: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/alexa_icons_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/alexa_icons_controller').default['show']>>>
    }
  }
  'invite_accept.preview': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/invites/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/invite_accept_controller').default['preview']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/invite_accept_controller').default['preview']>>>
    }
  }
  'invite_accept.accept': {
    methods: ["POST"]
    pattern: '/api/v1/invites/:token/accept'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/invite_accept_controller').default['accept']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/invite_accept_controller').default['accept']>>>
    }
  }
  'stores.stores.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/stores/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/store').updateStoreValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/store').updateStoreValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'stores.stores.categories': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/stores/:id/categories'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['categories']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['categories']>>>
    }
  }
  'stores.stores.reorder_categories': {
    methods: ["PATCH"]
    pattern: '/api/v1/stores/:id/categories'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/store').reorderStoreCategoriesValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/store').reorderStoreCategoriesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['reorderCategories']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['reorderCategories']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'stores.stores.reset_categories': {
    methods: ["DELETE"]
    pattern: '/api/v1/stores/:id/categories'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['resetCategories']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/stores_controller').default['resetCategories']>>>
    }
  }
  'backupSettings.backup_settings.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/backup-settings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['show']>>>
    }
  }
  'backupSettings.backup_settings.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/backup-settings'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/backup_setting').updateBackupSettingValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/backup_setting').updateBackupSettingValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'backupSettings.backup_settings.run': {
    methods: ["POST"]
    pattern: '/api/v1/backup-settings/run'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['run']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['run']>>>
    }
  }
  'backupSettings.backup_settings.download': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/backup-settings/download/:filename'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { filename: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['download']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['download']>>>
    }
  }
  'backupSettings.backup_settings.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/backup-settings/:filename'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { filename: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/backup_settings_controller').default['destroy']>>>
    }
  }
  'serverConfig.server_config.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/server-config'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/server_config_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/server_config_controller').default['show']>>>
    }
  }
  'serverConfig.server_config.update': {
    methods: ["PATCH"]
    pattern: '/api/v1/server-config'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/server_config').updateServerConfigValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/server_config').updateServerConfigValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/server_config_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/server_config_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'push.push_subscriptions.public_key': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/push/public-key'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/push_subscriptions_controller').default['publicKey']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/push_subscriptions_controller').default['publicKey']>>>
    }
  }
  'push.push_subscriptions.store': {
    methods: ["POST"]
    pattern: '/api/v1/push/subscriptions'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/push_subscription').subscribePushValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/push_subscription').subscribePushValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/push_subscriptions_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/push_subscriptions_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'push.push_subscriptions.destroy': {
    methods: ["DELETE"]
    pattern: '/api/v1/push/subscriptions/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/push_subscriptions_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/push_subscriptions_controller').default['destroy']>>>
    }
  }
  'push.push_subscriptions.catch_up': {
    methods: ["POST"]
    pattern: '/api/v1/push/catch-up'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/catch_up_push').catchUpPushValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/catch_up_push').catchUpPushValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/push_subscriptions_controller').default['catchUp']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/push_subscriptions_controller').default['catchUp']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
}
