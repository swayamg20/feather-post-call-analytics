const { DataTypes } = require('sequelize');
const sequelize = require('./database');

const PostCallAnalysis = sequelize.define(
  'PostCallAnalysis',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    analysisData: { type: DataTypes.JSON, allowNull: false, field: 'analysis_data' },
  },
  {
    tableName: 'post_call_analysis',
    underscored: true,
  },
);

module.exports = PostCallAnalysis;
