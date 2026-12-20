import sequelize from './db.js';
import {DataTypes} from 'sequelize';

export const Users = sequelize.define('users', {
  id: {type: DataTypes.INTEGER, primaryKey: true, unique: true, autoIncrement: true},
  chatId: {type: DataTypes.BIGINT, unique: true, allowNull: true},
  email: {type: DataTypes.STRING, unique: true, allowNull: true},
  password: {type: DataTypes.STRING, allowNull: true},
  name: {type: DataTypes.STRING, allowNull: false},
  instagram: {type: DataTypes.STRING},
  telegramUsername: {type: DataTypes.STRING, allowNull: true},
  adminNote: {type: DataTypes.TEXT, allowNull: true},
  avatar: {type: DataTypes.TEXT, allowNull: true},
  avatarSource: {type: DataTypes.STRING(32), allowNull: true},
  color: {type: DataTypes.STRING, allowNull: false},
  banned: {type: DataTypes.BOOLEAN, defaultValue: false},
  banReason: {type: DataTypes.STRING, allowNull: true},
  notifyMeetTelegram: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false},
  notifyMeetEmail: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false},
}, {
  timestamps: true
});

export const Cars = sequelize.define('cars', {
  id: {type: DataTypes.INTEGER, primaryKey: true, unique: true, autoIncrement: true},
  brand: {type: DataTypes.STRING, allowNull: false},
  model: {type: DataTypes.STRING, allowNull: false},
  year: {type: DataTypes.INTEGER, allowNull: false},
  number: {type: DataTypes.STRING, allowNull: false, unique: true},
  note: {type: DataTypes.TEXT},
  drive2: {type: DataTypes.TEXT},
  chatId: {
    type: DataTypes.BIGINT,
    allowNull: false,
    references: {
      model: Users,
      key: 'chatId'
    }
  }
}, {
  timestamps: true
});

// Установка связи между Users и Cars
Users.hasMany(Cars, {
  foreignKey: 'chatId',
  sourceKey: 'chatId',
});

Cars.belongsTo(Users, {
  foreignKey: 'chatId',
  targetKey: 'chatId',
});


export const Partners = sequelize.define('partners', {
  id: {type: DataTypes.INTEGER, primaryKey: true, unique: true, autoIncrement: true},
  title: {type: DataTypes.STRING, allowNull: false},
  slug: {type: DataTypes.STRING, allowNull: false},
  description: {type: DataTypes.TEXT, allowNull: false},
  instagram: {type: DataTypes.STRING, allowNull: true},
  telegram: {type: DataTypes.STRING, allowNull: true},
  whatsapp: {type: DataTypes.STRING, allowNull: true},
  max: {type: DataTypes.STRING, allowNull: true},
  vk: {type: DataTypes.STRING, allowNull: true},
  phones: {type: DataTypes.STRING, allowNull: false},
  site: {type: DataTypes.STRING, allowNull: true},
  yandex_profile: {type: DataTypes.STRING, allowNull: true},
  address: {type: DataTypes.STRING, allowNull: true},
  coordinates: {type: DataTypes.STRING, allowNull: true},
  active: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false},
  banned: {type: DataTypes.BOOLEAN, defaultValue: false},
  ban_reason: {type: DataTypes.STRING, allowNull: true},
  chatId: {
    type: DataTypes.BIGINT,
    allowNull: false,
    references: {
      model: Users,
      key: 'chatId'
    }
  }
}, {
  timestamps: true
});

export const PartnersCategories = sequelize.define('partnersCategories', {
  id: {type: DataTypes.INTEGER, primaryKey: true, unique: true, autoIncrement: true},
  label: {type: DataTypes.STRING, allowNull: false, unique: true},
  value: {type: DataTypes.STRING, allowNull: false, unique: true},
}, {
  timestamps: false
})

// Промежуточная таблица
export const PartnerCategoryConnect = sequelize.define('partnerCategoryConnect', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
    allowNull: false
  },
}, {
  timestamps: false,
});

// Настройка ассоциаций
Partners.belongsToMany(PartnersCategories, {through: PartnerCategoryConnect});
PartnersCategories.belongsToMany(Partners, {through: PartnerCategoryConnect});

// Установка связи между Users и Partners
Users.hasMany(Partners, {
  foreignKey: 'chatId',
  sourceKey: 'chatId',
});

Partners.belongsTo(Users, {
  foreignKey: 'chatId',
  targetKey: 'chatId',
});


export const Roles = sequelize.define('roles', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
    allowNull: false
  },
  value: {
    type: DataTypes.STRING,
    unique: true,
    allowNull: false
  },
  description: {
    type: DataTypes.STRING,
    allowNull: false
  }
}, {
  timestamps: false
});

export const UserRoles = sequelize.define('userRoles', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
    allowNull: false
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: Users,
      key: 'id'
    }
  },
  roleId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: Roles,
      key: 'id'
    }
  }
}, {
  timestamps: true
});

// Установка связи между Users и Roles
Users.belongsToMany(Roles, {
  through: UserRoles,
  foreignKey: 'userId',
  otherKey: 'roleId'
});

Roles.belongsToMany(Users, {
  through: UserRoles,
  foreignKey: 'roleId',
  otherKey: 'userId'
});

export const CarsImages = sequelize.define('carsImages', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
    allowNull: false
  },
  source: {
    type: DataTypes.STRING,
    allowNull: false
  },
  carId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: Cars,
      key: 'id'
    }
  },
  isMain: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  focalX: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 50,
  },
  focalY: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 50,
  },
})

export const PartnersImages = sequelize.define('partnerImages', {
  id: {
    type: DataTypes.INTEGER,
    autoIncrement: true,
    primaryKey: true,
    allowNull: false
  },
  source: {
    type: DataTypes.STRING,
    allowNull: false
  },
  partnerId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: Partners,
      key: 'id'
    }
  }
})

Cars.hasMany(CarsImages, {
  foreignKey: 'carId', // ссылается на поле carId в Images
  sourceKey: 'id'      // ссылается на id в Cars
});

CarsImages.belongsTo(Cars, {
  foreignKey: 'carId', // ссылается на поле carId в Images
  targetKey: 'id'      // ссылается на id в Cars
});

Partners.hasMany(PartnersImages, {
  foreignKey: 'partnerId', // ссылается на поле partnerId в Images
  sourceKey: 'id'      // ссылается на id в Partners
});

PartnersImages.belongsTo(Partners, {
  foreignKey: 'partnerId', // ссылается на поле partnerId в Images
  targetKey: 'id'      // ссылается на id в Partners
});

export const UserCompanies = sequelize.define(
  'user_companies',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      unique: true,
      autoIncrement: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,

      references: {
        model: 'users',
        key: 'id',
      },

      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    companyId: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
  },
  {
    timestamps: false,
    indexes: [
      {
        unique: true,
        fields: ['userId', 'companyId'],
      },
      {
        fields: ['companyId'],
      },
    ],
  },
);

Users.hasMany(UserCompanies, {
  foreignKey: 'userId',
  as: 'companies',
  onDelete: 'CASCADE',
});

UserCompanies.belongsTo(Users, {
  foreignKey: 'userId',
  as: 'user',
});

// Журнал событий для дашборда админки: регистрации, добавление авто,
// создание/обновление компаний, обновление данных пользователя.
// chatId — актор (мягкая ссылка, без FK, чтобы не ломаться при удалении).
export const Events = sequelize.define('events', {
  id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
  type: {type: DataTypes.STRING, allowNull: false},
  chatId: {type: DataTypes.BIGINT, allowNull: true},
  payload: {type: DataTypes.JSONB, allowNull: true},
}, {
  timestamps: true,
  indexes: [
    {fields: [{name: 'createdAt', order: 'DESC'}, {name: 'id', order: 'DESC'}]},
  ],
});

export const PasswordResetTokens = sequelize.define('passwordResetTokens', {
  id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: Users,
      key: 'id'
    }
  },
  token: {type: DataTypes.STRING(64), allowNull: false, unique: true},
  expiresAt: {type: DataTypes.DATE, allowNull: false},
  used: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false},
}, {
  tableName: 'passwordResetTokens',
  timestamps: true
});

Users.hasMany(PasswordResetTokens, {
  foreignKey: 'userId',
  as: 'resetTokens',
  onDelete: 'CASCADE',
});

PasswordResetTokens.belongsTo(Users, {
  foreignKey: 'userId',
  as: 'user',
});

export const CompanyAttachRequests = sequelize.define(
  'company_attach_requests',
  {
    id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: Users,
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    companyId: {type: DataTypes.INTEGER, allowNull: false},
    companyTitle: {type: DataTypes.STRING, allowNull: true},
    companySlug: {type: DataTypes.STRING, allowNull: true},
    status: {type: DataTypes.STRING(24), allowNull: false, defaultValue: 'pending'},
    phone: {type: DataTypes.STRING(32), allowNull: true},
    comment: {type: DataTypes.TEXT, allowNull: true},
    rejectReason: {type: DataTypes.TEXT, allowNull: true},
    reviewedBy: {type: DataTypes.BIGINT, allowNull: true},
    reviewedAt: {type: DataTypes.DATE, allowNull: true},
  },
  {
    tableName: 'company_attach_requests',
    timestamps: true,
    indexes: [
      {fields: ['status', 'createdAt']},
      {fields: ['companyId', 'status']},
      {fields: ['userId', 'companyId', 'status']},
    ],
  },
);

Users.hasMany(CompanyAttachRequests, {
  foreignKey: 'userId',
  as: 'companyAttachRequests',
  onDelete: 'CASCADE',
});

CompanyAttachRequests.belongsTo(Users, {
  foreignKey: 'userId',
  as: 'user',
});

export const CarTransferRequests = sequelize.define(
  'car_transfer_requests',
  {
    id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
    carId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: Cars,
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    requesterChatId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: {
        model: Users,
        key: 'chatId',
      },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    currentOwnerChatId: {
      type: DataTypes.BIGINT,
      allowNull: false,
    },
    carNumber: {type: DataTypes.STRING(32), allowNull: false},
    carTitle: {type: DataTypes.STRING(255), allowNull: true},
    status: {type: DataTypes.STRING(24), allowNull: false, defaultValue: 'pending'},
    comment: {type: DataTypes.TEXT, allowNull: false},
    rejectReason: {type: DataTypes.TEXT, allowNull: true},
    ownerNotified: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false},
    reviewedBy: {type: DataTypes.BIGINT, allowNull: true},
    reviewedAt: {type: DataTypes.DATE, allowNull: true},
  },
  {
    tableName: 'car_transfer_requests',
    timestamps: true,
    indexes: [
      {fields: ['status', 'createdAt']},
      {fields: ['carId', 'status']},
      {fields: ['requesterChatId', 'carId', 'status']},
    ],
  },
);

Cars.hasMany(CarTransferRequests, {
  foreignKey: 'carId',
  as: 'transferRequests',
  onDelete: 'CASCADE',
});

CarTransferRequests.belongsTo(Cars, {
  foreignKey: 'carId',
  as: 'car',
});

CarTransferRequests.belongsTo(Users, {
  foreignKey: 'requesterChatId',
  targetKey: 'chatId',
  as: 'requester',
});

CarTransferRequests.belongsTo(Users, {
  foreignKey: 'currentOwnerChatId',
  targetKey: 'chatId',
  as: 'currentOwner',
});

export const PushSubscriptions = sequelize.define(
  'push_subscriptions',
  {
    id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
    endpoint: {type: DataTypes.TEXT, allowNull: false, unique: true},
    p256dh: {type: DataTypes.TEXT, allowNull: false},
    auth: {type: DataTypes.TEXT, allowNull: false},
    chatId: {type: DataTypes.BIGINT, allowNull: true},
    userAgent: {type: DataTypes.STRING(300), allowNull: true},
  },
  {
    tableName: 'push_subscriptions',
    timestamps: true,
    indexes: [
      {fields: ['chatId']},
      {fields: ['createdAt']},
    ],
  },
);

export const BlogPostViews = sequelize.define(
  'blog_post_views',
  {
    id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
    slug: {type: DataTypes.STRING(200), allowNull: false},
    visitorHash: {type: DataTypes.STRING(64), allowNull: false},
    viewDate: {type: DataTypes.DATEONLY, allowNull: false},
  },
  {
    tableName: 'blog_post_views',
    timestamps: true,
    updatedAt: false,
    indexes: [
      {unique: true, fields: ['slug', 'visitorHash', 'viewDate']},
      {fields: ['slug']},
    ],
  },
);

export const PartnerViews = sequelize.define(
  'partner_views',
  {
    id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
    slug: {type: DataTypes.STRING(200), allowNull: false},
    visitorHash: {type: DataTypes.STRING(64), allowNull: false},
    viewDate: {type: DataTypes.DATEONLY, allowNull: false},
  },
  {
    tableName: 'partner_views',
    timestamps: true,
    updatedAt: false,
    indexes: [
      {unique: true, fields: ['slug', 'visitorHash', 'viewDate']},
      {fields: ['slug', 'viewDate']},
    ],
  },
);

export const PartnerClicks = sequelize.define(
  'partner_clicks',
  {
    id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
    slug: {type: DataTypes.STRING(200), allowNull: false},
    target: {type: DataTypes.STRING(40), allowNull: false},
    visitorHash: {type: DataTypes.STRING(64), allowNull: false},
    clickDate: {type: DataTypes.DATEONLY, allowNull: false},
  },
  {
    tableName: 'partner_clicks',
    timestamps: true,
    updatedAt: false,
    indexes: [
      {fields: ['slug', 'clickDate']},
      {fields: ['slug', 'target']},
    ],
  },
);
