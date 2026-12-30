# 版本记录

## 2.0.5

- 修复多条件删除时 BETWEEN、OR、NOT IN 等条件丢失或参数错位的问题。查询、更新和删除使用相同的条件生成逻辑。
- 修复同字段范围筛选只保留第一个操作符的问题。空 IN 不命中记录，写操作拒绝空 NOT IN、空条件对象和被忽略的 undefined 条件。
- 修复软删除与 OR 混用时的过滤范围。restore() 仅恢复已删除行，delete() 保持物理删除语义，软删除请使用 softDelete()。
- 更新、删除返回实际影响行数。复合主键写入校验完整键值，保留非自增主键和数字 0。复合主键不支持 deleteById 或级联写入。
- 手动嵌套事务内层回滚后，外层提交将回滚并报错。同一实例上的回调事务需逐个等待完成。
- 删列使用原生原子操作，拒绝不安全的无备份路径。修改列类型对简单表使用事务保护，不能保留约束和索引时拒绝重建。
- 修复 debug 关闭后仍输出 SQL 的问题，默认不记录绑定参数。释放连接时调用原生 close()。
- 修复导入库即运行测试、注册测试模型的问题。保留显式调用测试运行器的兼容接口。

## 2.0.4

新增：
1. 聚合查询max方法，查询字段最大值；
2. 聚合查询min方法，查询字段最小值；
3. 聚合查询sum方法，查询字段总和；
4. 聚合查询avg方法，查询字段平均值；

## 2.0.3

Bug修复：
1. 修复多条件匹配删除时只有第一个条件生效的问题；

优化：
1. 新增多条件的删除、查询、更新测试用例覆盖；
2. 清除2.0版本之前的冗余代码和测试用例，压缩Har包体积；

## 2.0.2

优化：
1. 支持状态管理V2装饰器@ObservedV2与@Trace和ORM内装饰器一起使用；

注意：
1. 由于装饰器Observed会清空类名属性，导致模型丢失类名，所以ibest-orm不支持与状态管理V1装饰器一起使用；

## 2.0.1

新增：
1. 更新关联关系的使用文档和测试用例；
2. 修复级联操作ManyToMany无法自动创建中间表问题；

## 2.0.0 (重构版本)

### 🎉 新特性

**核心架构**
- 新增 `MemoryAdapter` 支持预览器调试（开发测试基础ORM功能使用）
- 新增 `RelationalStoreAdapter` 封装鸿蒙原生数据库
- 优化 `IBestORMInit()` 简化初始化流程

**装饰器系统**
- `@Table()` - 表定义，支持自动推断表名
- `@Column()` - 列定义，支持自动推断类型
- `@PrimaryKey()` - 独立主键装饰器，支持复合主键
- `@NotNull()` - 非空约束
- `@CreatedAt()` / `@UpdatedAt()` - 自动时间戳
- `@SoftDelete()` - 软删除支持

**查询构建器**
- 链式查询 API：`query(Entity).where().orderBy().limit().find()`
- 对象风格条件：`{ age: { gte: 18, lte: 60 } }`
- 支持 `gt/gte/lt/lte/ne/like/in` 操作符
- `orWhere()` OR 条件查询
- `select()` 字段选择
- `orderBy()` 排序
- `limit()` / `offset()` 分页
- `groupBy()` 分组

**关联关系**
- `@HasOne` - 一对一
- `@HasMany` - 一对多
- `@BelongsTo` - 多对一
- `@ManyToMany` - 多对多
- `with()` 预加载，解决 N+1 问题
- `enableLazyLoading()` 延迟加载
- `CascadeType.Delete` 级联删除

**数据验证**
- `@Required` - 必填验证
- `@Length(min, max)` - 长度验证
- `@Range(min, max)` - 范围验证
- `@Min(value)` / `@Max(value)` - 最值验证
- `@Pattern(regex)` - 正则验证
- `@Email` - 邮箱验证

**事务管理**
- `beginTransaction()` / `commit()` / `rollback()`
- `transaction(async fn)` 回调式事务，自动提交/回滚
- 嵌套事务支持

**迁移系统**
- 新增字段自动添加
- 迁移日志记录
- 回滚 SQL 生成

**调试工具**
- `hasTable()` - 检查表是否存在
- `getTableInfo()` - 获取表结构信息
- `hasColumn()` - 检查列是否存在
- `getMigrationLogs()` - 获取迁移日志
- `getMigrationHistory()` - 查询迁移历史

**错误处理**
- 结构化错误码
- 中英文错误信息
- 包含解决建议

**日志系统**
- 支持 DEBUG/INFO/WARN/ERROR 级别
- SQL 执行日志
- 执行时间统计

**查询缓存**
- TTL 过期策略
- 按表名失效
- 可配置缓存大小

### ⚡ 优化

- 约定优于配置：驼峰自动转蛇形、`id` 自动识别为主键
- 类型自动推断：根据属性类型推断数据库列类型
- 批量操作优化：`insert([entities])` 批量插入
- 预加载优化：批量查询解决 N+1 问题

### 🗑️ 废弃

- 移除 `@Field` 装饰器，使用 `@Column` 替代
- 移除 `FieldType` 枚举，使用 `ColumnType` 替代
- 移除 `Model` 基类继承方式，使用装饰器定义
- 移除旧版 `Create/Update/Delete/Find` 等方法，使用 `insert/save/delete` 和查询构建器

---

## 1.1.0

新增：
1. 关联关系的装饰器方法：@HasOne、@HasMany、@BelongsTo和@ManyToMany；
2. 预加载支持：With、Preload、FirstWithRelations和FindWithRelations方法；
3. 延迟加载支持：EnableLazyLoading、PreloadRelation、LoadRelation、GetLoadedRelation、IsRelationLoaded和ReloadRelation方法；
4. 级联操作支持：Create、DeleteByEntity和Save方法新增支持级联操作的控制参数；

Bug修复：
1. 多个继承Model的实体类会污染其他字段；

## 1.0.0 初版
