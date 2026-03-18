const { DataTypes } = require('sequelize');
const sequelize = require('./database');

const Test = sequelize.define(
  'Test',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    testName: { type: DataTypes.STRING, allowNull: false, field: 'test_name' },
    agentId: { type: DataTypes.STRING, allowNull: false, field: 'agent_id' },
    summary: { type: DataTypes.TEXT, allowNull: true },
    version: { type: DataTypes.STRING, allowNull: false, defaultValue: 'v1' },
  },
  {
    tableName: 'tests',
    underscored: true,
  },
);

module.exports = Test;
