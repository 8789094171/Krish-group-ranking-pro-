import React from 'react';
import { GrowthCenterSection } from '../components/GrowthCenterSection';

interface GrowthCenterPageProps {
  onSelectGroup: (groupId: number) => void;
}

export const GrowthCenterPage: React.FC<GrowthCenterPageProps> = ({ onSelectGroup }) => {
  return (
    <div className="space-y-6">
      <GrowthCenterSection onSelectGroup={onSelectGroup} />
    </div>
  );
};
